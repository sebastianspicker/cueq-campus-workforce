/** Creates and withdraws closing periods; global and per-unit periods exclude each other per month. */
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ClosingStatus } from '@cueq/database';
import { CreateClosingPeriodSchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { lockClosingPeriodWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper } from '../audit/public.js';
import { PersonHelper } from '../people/public.js';
import { cutoffAtForPeriod } from './closing-cutoff-time.js';
import { parseMonthToRange } from './closing-period-range.js';

@Injectable()
export class ClosingPeriodCreateService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  async create(user: AuthenticatedIdentity, payload: unknown) {
    const actor = await this.personHelper.personForUser(user);
    const input = parseRequest(CreateClosingPeriodSchema, payload);
    const { from, to } = parseMonthToRange(input.month);
    const organizationUnitId = input.organizationUnitId ?? null;

    return this.prisma.$transaction(async (tx) => {
      // Serializes creation per month so the global/unit exclusion cannot race.
      await lockClosingPeriodWrites(tx, `create:${input.month}`);
      if (organizationUnitId) {
        const unit = await tx.organizationUnit.findUnique({
          where: { id: organizationUnitId },
          select: { id: true },
        });
        if (!unit) throw new NotFoundException('Organization unit not found.');
      }
      // A global request clashes with any period of the month; a unit request with its own or a global one.
      const existing = await tx.closingPeriod.findFirst({
        where: {
          periodStart: from,
          ...(organizationUnitId
            ? { OR: [{ organizationUnitId }, { organizationUnitId: null }] }
            : {}),
        },
        select: { id: true },
      });
      if (existing) throw new ConflictException('A closing period for this month already exists.');

      const now = new Date();
      const created = await tx.closingPeriod.create({
        data: {
          organizationUnitId,
          periodStart: from,
          periodEnd: to,
          status: ClosingStatus.OPEN,
          // Created after its cut-off: the job would lock it before anyone could work on it.
          reopenedAt: now >= cutoffAtForPeriod({ periodEnd: to }) ? now : undefined,
        },
      });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'CLOSING_PERIOD_CREATED',
          entityType: 'ClosingPeriod',
          entityId: created.id,
          after: { month: input.month, organizationUnitId, status: created.status },
        },
        tx,
      );
      return created;
    });
  }

  /** Takes back a period created by mistake, as long as nothing has happened in it. */
  async withdraw(user: AuthenticatedIdentity, closingPeriodId: string) {
    const actor = await this.personHelper.personForUser(user);
    return this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      const used =
        period.status !== ClosingStatus.OPEN ||
        period.leadApprovedAt ||
        period.hrApprovedAt ||
        (await tx.exportRun.count({ where: { closingPeriodId } })) ||
        (await tx.workflowInstance.count({
          where: { entityType: 'ClosingPeriod', entityId: closingPeriodId },
        }));
      if (used) {
        throw new ConflictException({
          code: 'CLOSING_PERIOD_IN_USE',
          message:
            'Only an open period without approval, export or correction can be withdrawn. Reopen it first if it is in review.',
        });
      }
      await tx.closingPeriod.delete({ where: { id: closingPeriodId } });
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'CLOSING_PERIOD_WITHDRAWN',
          entityType: 'ClosingPeriod',
          entityId: closingPeriodId,
          before: {
            organizationUnitId: period.organizationUnitId,
            periodStart: period.periodStart.toISOString(),
            periodEnd: period.periodEnd.toISOString(),
            status: period.status,
          },
        },
        tx,
      );
      return { id: closingPeriodId, withdrawn: true };
    });
  }
}
