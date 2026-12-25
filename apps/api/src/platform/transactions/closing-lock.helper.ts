/** Enforces closing-period write barriers and records blocked attempts. */
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { ClosingLockSource, ClosingStatus } from '@cueq/database';
import {
  AUDIT_WRITER_PORT,
  type AuditWriterPort,
} from '../../application/ports/audit-writer.port.js';
import { periodCoordinate } from '../../application/time/month-boundaries.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import { lockClosingPeriodWritesShared } from './transaction-lock.helper.js';

/** Context recorded when a closing-period write barrier denies a mutation. */
export interface ClosingBlockedAttemptInput {
  actorId: string;
  organizationUnitId: string | null;
  from: Date;
  to: Date;
  attemptedAction: string;
  entityType: string;
  entityId: string;
}

type ClosingPeriodRangeInput = Pick<
  ClosingBlockedAttemptInput,
  'organizationUnitId' | 'from' | 'to'
>;

type ClosingLockedPeriod = Prisma.ClosingPeriodGetPayload<object>;

/**
 * The first review of a month, before anybody has exported it. A month reopened for a correction is
 * in review too, but changes only through that correction.
 */
export const FIRST_REVIEW = {
  status: ClosingStatus.REVIEW,
  lockSource: { in: [ClosingLockSource.AUTO_CUTOFF, ClosingLockSource.MANUAL_REVIEW_START] },
} satisfies Prisma.ClosingPeriodWhereInput;

/** Every other locked state, named one by one: an unknown lock source must stay locked. */
const LOCKED_AFTER_FIRST_REVIEW = {
  OR: [
    { status: { in: [ClosingStatus.CLOSED, ClosingStatus.EXPORTED] } },
    {
      status: ClosingStatus.REVIEW,
      OR: [{ lockSource: null }, { lockSource: ClosingLockSource.HR_CORRECTION }],
    },
  ],
} satisfies Prisma.ClosingPeriodWhereInput;

function closingPeriodLockedConflictResponse(error: unknown): Record<string, unknown> | null {
  if (!(error instanceof ConflictException)) return null;
  const response = error.getResponse();
  if (
    typeof response !== 'object' ||
    response === null ||
    Reflect.get(response, 'code') !== 'CLOSING_PERIOD_LOCKED'
  ) {
    return null;
  }
  return response as Record<string, unknown>;
}

/**
 * Maps the Prisma schema `ClosingStatus` to the business-facing status.
 * The schema uses `CLOSED` but the business domain calls it `APPROVED`.
 * This mapping is intentional and permanent: the DB enum cannot be renamed
 * without a migration, so `CLOSED` === `APPROVED` by convention.
 */
export function toCoreClosingStatus(
  status: ClosingStatus,
): 'OPEN' | 'REVIEW' | 'APPROVED' | 'EXPORTED' {
  if (status === ClosingStatus.CLOSED) {
    return 'APPROVED';
  }

  return status as 'OPEN' | 'REVIEW' | 'EXPORTED';
}

function lockedPeriodEvidence(period: ClosingLockedPeriod) {
  return {
    closingPeriodId: period.id,
    status: toCoreClosingStatus(period.status),
    periodStart: period.periodStart.toISOString(),
    periodEnd: period.periodEnd.toISOString(),
    lockedAt: period.lockedAt?.toISOString() ?? null,
    lockSource: period.lockSource ?? null,
  };
}

/**
 * Enforces the closing-period write barrier and records denied mutation attempts for audit review.
 * Transaction-aware checks must be used again after the caller acquires its write locks.
 */
@Injectable()
export class ClosingLockHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AUDIT_WRITER_PORT) private readonly auditHelper: AuditWriterPort,
  ) {}

  async findOverlappingLockedClosingPeriod(input: {
    organizationUnitId: string | null;
    from: Date;
    to: Date;
  }) {
    const where = this.overlappingClosingPeriodWhere(input, true);

    return this.prisma.closingPeriod.findFirst({
      where,
      orderBy: { periodStart: 'desc' },
    });
  }

  async assertClosingPeriodUnlockedForRangeInTransaction(
    input: {
      organizationUnitId: string | null;
      from: Date;
      to: Date;
      /** Only for HR approving leave that was already requested. */
      allowFirstReview?: boolean;
    },
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    // Share-lock every overlapping period, including OPEN periods: writers run in
    // parallel, but a transition from OPEN to REVIEW (exclusive lock) must
    // serialize with them rather than slipping in after an unlocked-state read.
    const overlappingPeriods = await tx.closingPeriod.findMany({
      where: this.overlappingClosingPeriodWhere(input, false),
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    for (const period of overlappingPeriods) {
      await lockClosingPeriodWritesShared(tx, period.id);
    }

    const lockedPeriod = await tx.closingPeriod.findFirst({
      where: {
        ...this.overlappingClosingPeriodWhere(input, true),
        ...(input.allowFirstReview ? { AND: LOCKED_AFTER_FIRST_REVIEW } : {}),
      },
      orderBy: { periodStart: 'desc' },
    });

    if (!lockedPeriod) {
      return;
    }

    throw new ConflictException({
      code: 'CLOSING_PERIOD_LOCKED',
      message: 'Requested mutation overlaps with a locked closing period.',
      closingPeriodId: lockedPeriod.id,
      status: toCoreClosingStatus(lockedPeriod.status),
      periodStart: lockedPeriod.periodStart.toISOString(),
      periodEnd: lockedPeriod.periodEnd.toISOString(),
      lockSource: lockedPeriod.lockSource ?? null,
    });
  }

  /** Rejects the first of several ranges that overlaps a locked period. */
  async assertClosingPeriodsUnlockedForRangesInTransaction(
    inputs: ClosingBlockedAttemptInput[],
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const lockedPeriods = await this.lockedClosingPeriodsForRangesInTransaction(inputs, tx);
    const lockedPeriod = inputs.map((input) => lockedPeriods.get(input)).find(Boolean);
    if (!lockedPeriod) return;

    throw new ConflictException({
      code: 'CLOSING_PERIOD_LOCKED',
      message: 'Requested mutation overlaps with a locked closing period.',
      closingPeriodId: lockedPeriod.id,
      status: toCoreClosingStatus(lockedPeriod.status),
      periodStart: lockedPeriod.periodStart.toISOString(),
      periodEnd: lockedPeriod.periodEnd.toISOString(),
      lockSource: lockedPeriod.lockSource ?? null,
    });
  }

  /**
   * Names the locked period of every range that overlaps one. All overlapping periods are
   * share-locked before their state is read, so none can lock while the caller still writes.
   */
  async lockedClosingPeriodsForRangesInTransaction<T extends ClosingPeriodRangeInput>(
    inputs: T[],
    tx: Prisma.TransactionClient,
  ): Promise<Map<T, ClosingLockedPeriod>> {
    const lockedByInput = new Map<T, ClosingLockedPeriod>();
    if (inputs.length === 0) return lockedByInput;

    const unitIds = new Set(inputs.flatMap((input) => input.organizationUnitId ?? []));
    const where: Prisma.ClosingPeriodWhereInput = {
      periodStart: {
        lte: periodCoordinate(new Date(Math.max(...inputs.map(({ to }) => to.getTime())))),
      },
      periodEnd: {
        gte: periodCoordinate(new Date(Math.min(...inputs.map(({ from }) => from.getTime())))),
      },
      OR: [{ organizationUnitId: null }, { organizationUnitId: { in: [...unitIds] } }],
    };
    const candidates = await tx.closingPeriod.findMany({ where, orderBy: { id: 'asc' } });
    for (const period of candidates) {
      if (inputs.some((input) => this.periodOverlapsInput(period, input))) {
        await lockClosingPeriodWritesShared(tx, period.id);
      }
    }

    const lockedPeriods = await tx.closingPeriod.findMany({
      where: {
        ...where,
        status: { in: [ClosingStatus.REVIEW, ClosingStatus.CLOSED, ClosingStatus.EXPORTED] },
      },
      orderBy: { periodStart: 'desc' },
    });
    for (const input of inputs) {
      const lockedPeriod = lockedPeriods.find((period) => this.periodOverlapsInput(period, input));
      if (lockedPeriod) lockedByInput.set(input, lockedPeriod);
    }
    return lockedByInput;
  }

  private overlappingClosingPeriodWhere(
    input: {
      organizationUnitId: string | null;
      from: Date;
      to: Date;
    },
    lockedOnly: boolean,
  ): Prisma.ClosingPeriodWhereInput {
    return {
      periodStart: { lte: periodCoordinate(input.to) },
      periodEnd: { gte: periodCoordinate(input.from) },
      ...(lockedOnly
        ? {
            status: {
              in: [ClosingStatus.REVIEW, ClosingStatus.CLOSED, ClosingStatus.EXPORTED],
            },
          }
        : {}),
      ...(input.organizationUnitId
        ? {
            OR: [
              { organizationUnitId: input.organizationUnitId },
              { organizationUnitId: null },
            ] as Prisma.ClosingPeriodWhereInput[],
          }
        : { organizationUnitId: null }),
    };
  }

  private periodOverlapsInput(
    period: ClosingLockedPeriod,
    input: ClosingPeriodRangeInput,
  ): boolean {
    return (
      period.periodStart <= periodCoordinate(input.to) &&
      period.periodEnd >= periodCoordinate(input.from) &&
      (input.organizationUnitId
        ? period.organizationUnitId === input.organizationUnitId ||
          period.organizationUnitId === null
        : period.organizationUnitId === null)
    );
  }

  private async appendClosingLockBlockedAudit(
    input: ClosingBlockedAttemptInput,
    after: Prisma.JsonObject,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    await this.auditHelper.appendAudit(
      {
        actorId: input.actorId,
        action: 'CLOSING_LOCK_BLOCKED',
        entityType: input.entityType,
        entityId: input.entityId,
        before: {
          attemptedAction: input.attemptedAction,
          from: input.from.toISOString(),
          to: input.to.toISOString(),
          organizationUnitId: input.organizationUnitId,
        },
        after,
      },
      tx,
    );
  }

  /** Records a denial that the caller reports instead of failing; it commits with the caller. */
  async auditBlockedAttempt(
    input: ClosingBlockedAttemptInput,
    period: ClosingLockedPeriod,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await this.appendClosingLockBlockedAudit(input, lockedPeriodEvidence(period), tx);
  }

  async assertClosingPeriodUnlockedForRange(input: ClosingBlockedAttemptInput) {
    const period = await this.findOverlappingLockedClosingPeriod({
      organizationUnitId: input.organizationUnitId,
      from: input.from,
      to: input.to,
    });

    if (!period) {
      return;
    }

    await this.appendClosingLockBlockedAudit(input, lockedPeriodEvidence(period));

    throw new ConflictException({
      code: 'CLOSING_PERIOD_LOCKED',
      message: 'Requested mutation overlaps with a locked closing period.',
      closingPeriodId: period.id,
      status: toCoreClosingStatus(period.status),
      periodStart: period.periodStart.toISOString(),
      periodEnd: period.periodEnd.toISOString(),
      lockSource: period.lockSource ?? null,
    });
  }

  async rethrowWithDurableClosingAudit(
    error: unknown,
    input: ClosingBlockedAttemptInput,
  ): Promise<never> {
    const conflict = closingPeriodLockedConflictResponse(error);
    if (conflict) {
      // The decisive guard runs inside the mutation transaction. If it catches
      // a period that locked after the preliminary check, that transaction
      // rolls back. Persist the denial from the captured conflict payload;
      // re-querying mutable closing state here could miss the audit if a reopen
      // commits between the rollback and this handler.
      await this.appendClosingLockBlockedAudit(input, {
        closingPeriodId:
          typeof conflict.closingPeriodId === 'string' ? conflict.closingPeriodId : null,
        status: typeof conflict.status === 'string' ? conflict.status : null,
        periodStart: typeof conflict.periodStart === 'string' ? conflict.periodStart : null,
        periodEnd: typeof conflict.periodEnd === 'string' ? conflict.periodEnd : null,
        lockSource:
          typeof conflict.lockSource === 'string' || conflict.lockSource === null
            ? conflict.lockSource
            : null,
      });
    }
    throw error;
  }
}
