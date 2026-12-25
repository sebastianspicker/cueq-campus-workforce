/** Orchestrates monthly closing lifecycle, correction, cutoff, and export operations. */
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ClosingLockSource, ClosingStatus, Role } from '@cueq/database';
import { ClosingPeriodMonthQuerySchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper } from '../audit/public.js';
import {
  CLOSING_READ_ROLES,
  EXPORT_DOWNLOAD_ROLES,
  HR_LIKE_ROLES,
  PersonHelper,
} from '../people/public.js';
import { ClosingChecklistHelper } from './closing-checklist.helper.js';
import { ClosingCorrectionHelper } from './closing-correction.helper.js';
import { ClosingExportHelper } from './closing-export.helper.js';
import { ClosingLifecycleHelper } from './closing-lifecycle.helper.js';
import { closingAutoCutoffEnabled } from './closing-config.js';
import { scanOpenClosingPeriods } from './closing-cutoff-scan.js';
import { cutoffAtForPeriod } from './closing-cutoff-time.js';
import {
  closingExportMetadataSelect,
  closingPeriodViewInclude,
  describeClosingPeriods,
  describeExportRuns,
} from './closing-period-view.js';
import { parseMonthToRange } from './closing-period-range.js';
import { lockClosingPeriodWrites } from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { TIME_ACCOUNTS_PORT, type TimeAccountsPort } from '../attendance/public.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';

/** The job is nobody's decision, so no person is named for it. */
const CUTOFF_ACTOR_ID = 'system:closing-cutoff';

type DuePeriod = { id: string; cutoff: Date };

function isRetryableConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' && response !== null && Reflect.get(response, 'retryable') === true
  );
}

/**
 * Orchestrates monthly-closing lifecycle transitions, safeguards, corrections, and payroll exports.
 * Closing status is a write barrier for operational data and every transition is audit-backed.
 */
@Injectable()
export class ClosingDomainService {
  private readonly logger = new Logger(ClosingDomainService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(ClosingChecklistHelper) private readonly checklistHelper: ClosingChecklistHelper,
    @Inject(ClosingExportHelper) private readonly exportHelper: ClosingExportHelper,
    @Inject(ClosingCorrectionHelper) private readonly correctionHelper: ClosingCorrectionHelper,
    @Inject(ClosingLifecycleHelper) private readonly lifecycleHelper: ClosingLifecycleHelper,
    @Inject(TIME_ACCOUNTS_PORT) private readonly timeAccounts: TimeAccountsPort,
  ) {}

  async runClosingCutoff(now: Date = new Date()) {
    if (!closingAutoCutoffEnabled()) {
      return {
        enabled: false,
        evaluated: 0,
        transitioned: 0,
        busy: 0,
        failed: 0,
      };
    }

    let transitioned = 0;
    let failed = 0;
    const busyPeriods: DuePeriod[] = [];
    const transition = async (due: DuePeriod) => {
      const outcome = await this.transitionDuePeriod(due, now);
      if (outcome === 'transitioned') transitioned += 1;
      if (outcome === 'failed') failed += 1;
      return outcome;
    };
    const evaluated = await scanOpenClosingPeriods(this.prisma, async (periods) => {
      for (const period of periods) {
        const due = { id: period.id, cutoff: cutoffAtForPeriod(period) };
        if (now >= due.cutoff && (await transition(due)) === 'busy') busyPeriods.push(due);
      }
    });

    // Whoever held them is usually done by now; what is still busy waits for the next run.
    let busy = 0;
    for (const due of busyPeriods) {
      if ((await transition(due)) === 'busy') busy += 1;
    }

    return {
      enabled: true,
      evaluated,
      transitioned,
      busy,
      failed,
    };
  }

  /** One period per transaction; whatever happens to it must not stop the others. */
  private async transitionDuePeriod(
    { id, cutoff }: DuePeriod,
    now: Date,
  ): Promise<'transitioned' | 'skipped' | 'busy' | 'failed'> {
    try {
      const didTransition = await this.prisma.$transaction(async (tx) => {
        await lockClosingPeriodWrites(tx, id);
        const current = await tx.closingPeriod.findUnique({ where: { id } });
        if (!current || current.status !== ClosingStatus.OPEN || current.reopenedAt) return false;

        await tx.closingPeriod.update({
          where: { id: current.id },
          data: {
            status: ClosingStatus.REVIEW,
            lockedAt: now,
            lockSource: ClosingLockSource.AUTO_CUTOFF,
          },
        });
        await this.auditHelper.appendAudit(
          {
            actorId: CUTOFF_ACTOR_ID,
            automatic: true,
            action: 'CLOSING_CUTOFF_APPLIED',
            entityType: 'ClosingPeriod',
            entityId: current.id,
            before: { status: 'OPEN' },
            after: {
              status: 'REVIEW',
              lockedAt: now.toISOString(),
              lockSource: 'AUTO_CUTOFF',
              cutoffAt: cutoff.toISOString(),
            },
          },
          tx,
        );
        return true;
      });

      if (!didTransition) return 'skipped';
      await this.reportCutoffViolations(id);
      return 'transitioned';
    } catch (error) {
      if (isRetryableConflict(error)) return 'busy';
      this.logger.error(`Cut-off of closing period ${id} failed: ${String(error)}`);
      return 'failed';
    }
  }

  /**
   * Announces what stops the period that just entered review. It runs after the transition, without
   * its locks, and a failure here must not undo the cut-off.
   */
  private async reportCutoffViolations(periodId: string): Promise<void> {
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const period = await tx.closingPeriod.findUniqueOrThrow({ where: { id: periodId } });
          const checklist = await this.checklistHelper.evaluate(tx, period);
          await this.checklistHelper.reportViolations(period, checklist, tx);
        },
        { ...LONG_TRANSACTION_OPTIONS, isolationLevel: 'RepeatableRead' },
      );
    } catch (error) {
      this.logger.warn(
        `Checklist of closing period ${periodId} could not be reported: ${String(error)}`,
      );
    }
  }

  async listClosingPeriods(
    user: AuthenticatedIdentity,
    fromMonth?: string,
    toMonth?: string,
    organizationUnitId?: string,
  ) {
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(ClosingPeriodMonthQuerySchema, {
      from: fromMonth,
      to: toMonth,
      organizationUnitId,
    });
    if (!CLOSING_READ_ROLES.has(user.role)) {
      throw new ForbiddenException('Role does not permit reading closing periods.');
    }

    if (
      user.role === Role.TEAM_LEAD &&
      parsed.organizationUnitId &&
      parsed.organizationUnitId !== actor.organizationUnitId
    ) {
      throw new ForbiddenException('Team leads can only access closing periods in their own unit.');
    }

    const from = parsed.from ? parseMonthToRange(parsed.from).from : undefined;
    const to = parsed.to ? parseMonthToRange(parsed.to).to : undefined;
    const targetOuId =
      user.role === Role.TEAM_LEAD ? actor.organizationUnitId : parsed.organizationUnitId;

    const periods = await this.prisma.closingPeriod.findMany({
      where: {
        organizationUnitId: targetOuId,
        ...(to ? { periodStart: { lte: to } } : {}),
        ...(from ? { periodEnd: { gte: from } } : {}),
      },
      include: closingPeriodViewInclude,
      orderBy: { periodStart: 'desc' },
    });

    return describeClosingPeriods(this.prisma, periods);
  }

  /** What payroll needs to fetch the files: exported months and their runs, nothing else. */
  async listExports(user: AuthenticatedIdentity, query: unknown) {
    if (!EXPORT_DOWNLOAD_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin/Payroll can list payroll export files.');
    }
    const parsed = parseRequest(ClosingPeriodMonthQuerySchema, query);
    const from = parsed.from ? parseMonthToRange(parsed.from).from : undefined;
    const to = parsed.to ? parseMonthToRange(parsed.to).to : undefined;
    const periods = await this.prisma.closingPeriod.findMany({
      where: {
        status: ClosingStatus.EXPORTED,
        ...(parsed.organizationUnitId ? { organizationUnitId: parsed.organizationUnitId } : {}),
        ...(to ? { periodStart: { lte: to } } : {}),
        ...(from ? { periodEnd: { gte: from } } : {}),
      },
      select: {
        id: true,
        organizationUnitId: true,
        organizationUnit: { select: { name: true } },
        periodStart: true,
        periodEnd: true,
        closedAt: true,
        exportRuns: { select: closingExportMetadataSelect },
      },
      orderBy: [{ periodStart: 'desc' }, { id: 'asc' }],
    });
    return periods.map((period) => ({
      closingPeriodId: period.id,
      organizationUnitId: period.organizationUnitId,
      organizationUnitName: period.organizationUnit?.name ?? null,
      periodStart: period.periodStart.toISOString(),
      periodEnd: period.periodEnd.toISOString(),
      exportRuns: describeExportRuns(period.exportRuns, period.closedAt),
    }));
  }

  async getClosingPeriod(user: AuthenticatedIdentity, closingPeriodId: string) {
    const actor = await this.personHelper.personForUser(user);
    if (!CLOSING_READ_ROLES.has(user.role)) {
      throw new ForbiddenException('Role does not permit reading closing periods.');
    }

    const period = await this.prisma.closingPeriod.findUnique({
      where: { id: closingPeriodId },
      include: closingPeriodViewInclude,
    });
    if (!period) {
      throw new NotFoundException('Closing period not found.');
    }

    if (user.role === Role.TEAM_LEAD && period.organizationUnitId !== actor.organizationUnitId) {
      throw new ForbiddenException('Team leads can only access closing periods in their own unit.');
    }

    const [described] = await describeClosingPeriods(this.prisma, [period]);
    return described;
  }

  async startClosingReview(user: AuthenticatedIdentity, closingPeriodId: string) {
    return this.lifecycleHelper.startClosingReview(user, closingPeriodId);
  }

  async leadApproveClosing(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload?: unknown,
  ) {
    return this.lifecycleHelper.leadApproveClosing(user, closingPeriodId, payload);
  }

  async reopenClosing(user: AuthenticatedIdentity, closingPeriodId: string, payload?: unknown) {
    return this.lifecycleHelper.reopenClosing(user, closingPeriodId, payload);
  }

  async approveClosing(user: AuthenticatedIdentity, closingPeriodId: string) {
    return this.lifecycleHelper.approveClosing(user, closingPeriodId);
  }

  async closingChecklist(user: AuthenticatedIdentity, closingPeriodId: string) {
    return this.checklistHelper.closingChecklist(user, closingPeriodId);
  }

  async closingChecklistFindings(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    code: string,
    query: unknown,
  ) {
    return this.checklistHelper.closingChecklistFindings(user, closingPeriodId, code, query);
  }

  async exportClosing(user: AuthenticatedIdentity, closingPeriodId: string, payload?: unknown) {
    return this.exportHelper.exportClosing(user, closingPeriodId, payload);
  }

  async getExportRunCsv(user: AuthenticatedIdentity, closingPeriodId: string, runId: string) {
    return this.exportHelper.getExportRunCsv(user, closingPeriodId, runId);
  }

  async getExportRunArtifact(user: AuthenticatedIdentity, closingPeriodId: string, runId: string) {
    return this.exportHelper.getExportRunArtifact(user, closingPeriodId, runId);
  }

  async postCloseCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    reason?: string,
  ): Promise<unknown> {
    return this.correctionHelper.postCloseCorrection(user, closingPeriodId, reason);
  }

  async applyPostCloseBookingCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload: unknown,
  ) {
    return this.correctionHelper.applyPostCloseBookingCorrection(user, closingPeriodId, payload);
  }

  async applyPostCloseAbsenceCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload: unknown,
  ) {
    return this.correctionHelper.applyPostCloseAbsenceCorrection(user, closingPeriodId, payload);
  }

  async prepareTimeAccounts(user: AuthenticatedIdentity, closingPeriodId: string) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can prepare time accounts.');
    }
    const actor = await this.personHelper.personForUser(user);
    return this.timeAccounts.prepareClosingPeriod(actor.id, closingPeriodId);
  }
}
