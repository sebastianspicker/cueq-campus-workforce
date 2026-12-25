/** Resolves and versions the working-time threshold policy. */
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { ClosingStatus, type Prisma } from '@cueq/database';
import type { TimeThresholdsResult, TimeThresholdsUpsert } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { berlinDate } from '../../application/time/berlin-day.js';
import { AuditHelper } from '../audit/public.js';
import { lockPolicyWrites } from '../../platform/transactions/transaction-lock.helper.js';

/** Resolved working-time thresholds from the active TimeThresholdPolicy. */
export interface TimeThresholds {
  /** Configured daily-duration threshold used by closing checks. */
  dailyMaxMinutes: number;
  /** Configured minimum rest threshold used by closing checks. */
  minRestMinutes: number;
}

/** The rules of the catalog with the limits HR has set. */
export function withThresholds<
  T extends { restRule: { minRestHours: number }; maxHoursRule: { maxDailyHoursExtended: number } },
>(rules: T, thresholds: TimeThresholds): T {
  return {
    ...rules,
    restRule: { ...rules.restRule, minRestHours: thresholds.minRestMinutes / 60 },
    maxHoursRule: { ...rules.maxHoursRule, maxDailyHoursExtended: thresholds.dailyMaxMinutes / 60 },
  };
}

const ARBZG_DEFAULTS: TimeThresholds = {
  dailyMaxMinutes: 600, // Repository fallback: extended 10-hour daily threshold.
  minRestMinutes: 660, // Repository fallback: 11-hour minimum rest.
};

type ThresholdVersion = TimeThresholds & {
  id: string;
  activeFrom: Date;
  activeTo: Date | null;
  createdAt: Date;
};

/** The version entered last, whatever month it is for. */
function latestVersion(versions: ThresholdVersion[]): ThresholdVersion | undefined {
  return versions.reduce<ThresholdVersion | undefined>(
    (latest, version) =>
      !latest ||
      version.createdAt > latest.createdAt ||
      (version.createdAt.getTime() === latest.createdAt.getTime() && version.id > latest.id)
        ? version
        : latest,
    undefined,
  );
}

/** False for a version that was replaced before it ever applied. */
function isInForce(version: ThresholdVersion): boolean {
  return version.activeTo === null || version.activeTo > version.activeFrom;
}

function auditValues(version: ThresholdVersion) {
  return {
    id: version.id,
    dailyMaxMinutes: version.dailyMaxMinutes,
    minRestMinutes: version.minRestMinutes,
    activeFrom: version.activeFrom.toISOString(),
    activeTo: version.activeTo?.toISOString() ?? null,
  };
}

/** A month under review or closed must not be judged by other limits afterwards. */
async function assertNoLockedMonth(
  tx: Prisma.TransactionClient,
  from: Date,
  to: Date | null,
): Promise<void> {
  const locked = await tx.closingPeriod.findFirst({
    where: {
      status: { in: [ClosingStatus.REVIEW, ClosingStatus.CLOSED, ClosingStatus.EXPORTED] },
      periodEnd: { gte: from },
      ...(to ? { periodStart: { lt: to } } : {}),
    },
    orderBy: { periodStart: 'desc' },
    select: { id: true, periodStart: true },
  });
  if (!locked) return;

  throw new ConflictException({
    code: 'TIME_THRESHOLD_MONTH_LOCKED',
    message:
      'These limits would change a month that is in review or closed. Choose a later month or reopen the closing period first.',
    closingPeriodId: locked.id,
    periodStart: locked.periodStart.toISOString(),
  });
}

/**
 * Resolves and versions configurable working-time thresholds under a policy lock, with audit-backed changes.
 */
@Injectable()
export class TimeThresholdPolicyHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
  ) {}

  /** The thresholds in force today and every version that applied or will apply. */
  async getOverview(): Promise<TimeThresholdsResult> {
    const [current, versions] = await Promise.all([
      this.getThresholdsAt(new Date()),
      this.prisma.timeThresholdPolicy.findMany({
        orderBy: [{ activeFrom: 'desc' }, { id: 'desc' }],
      }),
    ]);
    return {
      ...current,
      latestVersionId: latestVersion(versions)?.id ?? null,
      versions: versions.filter(isInForce).map(auditValues),
    };
  }

  /**
   * The thresholds in force at an instant. The migration stamped the first version with its own run
   * time, so earlier instants use the version that was created first. Without any version the
   * repository's 10-hour/11-hour baseline applies.
   */
  async getThresholdsAt(
    instant: Date,
    db: Pick<Prisma.TransactionClient, 'timeThresholdPolicy'> = this.prisma,
  ): Promise<TimeThresholds> {
    return (await this.thresholdsByInstant(db))(instant);
  }

  /** getThresholdsAt for any number of instants with one query. */
  async thresholdsByInstant(
    db: Pick<Prisma.TransactionClient, 'timeThresholdPolicy'> = this.prisma,
  ): Promise<(instant: Date) => TimeThresholds> {
    const versions = await db.timeThresholdPolicy.findMany({
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return (instant) => {
      const version =
        versions.find(
          (candidate) =>
            candidate.activeFrom <= instant &&
            (candidate.activeTo === null || instant < candidate.activeTo),
        ) ?? versions[0];
      return version
        ? { dailyMaxMinutes: version.dailyMaxMinutes, minRestMinutes: version.minRestMinutes }
        : ARBZG_DEFAULTS;
    };
  }

  /**
   * Starts a new version on the first of a month. It replaces what applied from then on, except a
   * version already planned for a later month. Months in review or closed keep their thresholds.
   */
  async upsertThresholds(
    input: TimeThresholdsUpsert,
    actorId: string,
  ): Promise<TimeThresholdsResult> {
    const { dailyMaxMinutes, minRestMinutes, exceptionBasis } = input;
    const now = new Date();
    const month = input.effectiveFrom ?? berlinDate(now).slice(0, 7);
    const activeFrom = new Date(`${month}-01T00:00:00.000Z`);

    await this.prisma.$transaction(async (tx) => {
      await lockPolicyWrites(tx, 'time-thresholds');

      const versions = await tx.timeThresholdPolicy.findMany({ orderBy: { activeFrom: 'asc' } });
      if (
        input.expectedVersionId !== undefined &&
        input.expectedVersionId !== (latestVersion(versions)?.id ?? null)
      ) {
        throw new ConflictException({
          code: 'TIME_THRESHOLDS_CHANGED',
          message: 'Someone else changed these limits in the meantime. Reload them and try again.',
        });
      }
      const planned = versions.find(
        (version) =>
          version.activeFrom > now && version.activeFrom > activeFrom && isInForce(version),
      );
      const activeTo = planned?.activeFrom ?? null;
      await assertNoLockedMonth(tx, activeFrom, activeTo);

      if (versions.length === 0) {
        // Keeps the baseline for the months before the first version.
        await tx.timeThresholdPolicy.create({
          data: { ...ARBZG_DEFAULTS, activeFrom: new Date(0), activeTo: activeFrom },
        });
      }
      const replaced = versions.filter(
        (version) =>
          isInForce(version) &&
          (version.activeTo === null || version.activeTo > activeFrom) &&
          (activeTo === null || version.activeFrom < activeTo),
      );
      for (const version of replaced) {
        // A version that starts later than the new one never applies: it ends where it starts.
        const end = version.activeFrom > activeFrom ? version.activeFrom : activeFrom;
        await tx.timeThresholdPolicy.update({ where: { id: version.id }, data: { activeTo: end } });
      }

      const created = await tx.timeThresholdPolicy.create({
        data: { dailyMaxMinutes, minRestMinutes, activeFrom, activeTo },
      });

      await this.auditHelper.appendAudit(
        {
          actorId,
          action: 'TIME_THRESHOLD_POLICY_UPDATED',
          entityType: 'TimeThresholdPolicy',
          entityId: created.id,
          before: replaced.map(auditValues),
          after: auditValues(created),
          reason: exceptionBasis,
        },
        tx,
      );
    });
    return this.getOverview();
  }
}
