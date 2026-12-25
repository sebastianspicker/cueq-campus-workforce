/** Creates, recalculates, lists, and explicitly reconciles appointment time accounts. */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AbsenceStatus, ClosingStatus, Role } from '@cueq/database';
import type { Prisma } from '@cueq/database';
import {
  DiscardTimeAccountSchema,
  SplitTimeAccountSchema,
  TimeAccountQuerySchema,
} from '@cueq/contracts';
import type {
  ClosingAccount,
  ClosingPlanReview,
  MissingTimeAccount,
  OutsidePlanAccount,
  TimeAccountClosingPeriod,
  TimeAccountReadClient,
  TimeAccountsPort,
} from '../../application/ports/time-accounts.port.js';
import { boundaryInstant } from '../../application/time/month-boundaries.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';
import {
  lockClosingPeriodWrites,
  lockEmploymentPopulationWrites,
  lockPersonWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { AssignmentHelper, PersonHelper } from '../people/public.js';
import { accountsWithOpenOvertime, approvedOvertime } from './approved-overtime.js';
import { roundToTwo, WORKING_TIME_CATEGORIES } from '@cueq/domain';
import {
  actualHoursForInterval,
  inclusivePeriodEndToExclusive,
  targetHoursForDay,
  targetHoursForInterval,
} from './time-account-calculation.helper.js';

type AccountRow = Prisma.TimeAccountGetPayload<object>;
type PlannedSegment = {
  personId: string;
  assignmentId: string;
  periodStart: Date;
  periodEnd: Date;
  calculationEnd: Date;
  targetHours: number;
  actualHours: number;
  balance: number;
};

function accountDto(account: AccountRow) {
  return {
    ...account,
    periodStart: account.periodStart.toISOString(),
    periodEnd: account.periodEnd.toISOString(),
    targetHours: account.targetHours.toNumber(),
    actualHours: account.actualHours.toNumber(),
    balance: account.balance.toNumber(),
    overtimeHours: account.overtimeHours.toNumber(),
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

function intervalKey(from: Date, to: Date): string {
  return `${from.toISOString()}|${to.toISOString()}`;
}

function intervalsOverlap(left: { periodStart: Date; periodEnd: Date }, right: PlannedSegment) {
  return left.periodStart < right.calculationEnd && left.periodEnd > right.periodStart;
}

function reconciliationRequired(message: string): ConflictException {
  return new ConflictException({ code: 'TIME_ACCOUNT_RECONCILIATION_REQUIRED', message });
}

/** Overtime requests that still wait for a decision and so still need their account. */
/** Most appointments one refusal names. */
const MAX_NAMED_APPOINTMENTS = 100;

/**
 * Notes why an appointment cannot be planned instead of stopping at the first one, so that the
 * checklist still shows everyone else and HR sees all of them at once.
 */
function planOrProblem<T>(
  problems: MissingTimeAccount[],
  assignment: { id: string; personId: string },
  period: TimeAccountClosingPeriod,
  run: () => T,
): T | null {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof ConflictException)) throw error;
    const response = error.getResponse() as { code: string; message: string };
    problems.push({
      reason: response.code,
      message: response.message,
      personId: assignment.personId,
      assignmentId: assignment.id,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
    });
    return null;
  }
}

function namedAppointments(entries: MissingTimeAccount[]) {
  return entries
    .slice(0, MAX_NAMED_APPOINTMENTS)
    .map(({ reason, personId, assignmentId }) => ({ reason, personId, assignmentId }));
}

function accountMatchesCalculation(account: AccountRow, segment: PlannedSegment): boolean {
  return (
    Math.abs(account.targetHours.toNumber() - segment.targetHours) < 0.005 &&
    Math.abs(account.actualHours.toNumber() - segment.actualHours) < 0.005 &&
    Math.abs(account.balance.toNumber() - segment.balance) < 0.005
  );
}

function planAssignmentWhere(
  period: TimeAccountClosingPeriod,
): Prisma.EmploymentAssignmentWhereInput {
  return {
    AND: [
      { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: period.periodEnd } }] },
      { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: period.periodStart } }] },
    ],
    ...(period.organizationUnitId
      ? {
          terms: {
            some: {
              organizationUnitId: period.organizationUnitId,
              AND: [
                { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: period.periodEnd } }] },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.periodStart } }] },
              ],
            },
          },
        }
      : {}),
  };
}

function groupByAppointment<T extends { personId: string; assignmentId: string }>(rows: T[]) {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.personId}|${row.assignmentId}`;
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  return grouped;
}

@Injectable()
export class TimeAccountService implements TimeAccountsPort {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly people: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignments: AssignmentHelper,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
    @Inject(ClosingLockHelper) private readonly closingLocks: ClosingLockHelper,
  ) {}

  async listMine(user: AuthenticatedIdentity, query: unknown) {
    const actor = await this.people.personForUser(user);
    const input = parseRequest(TimeAccountQuerySchema, query);
    const personId = input.personId ?? actor.id;
    if (personId !== actor.id && user.role !== Role.HR && user.role !== Role.ADMIN) {
      throw new ForbiddenException("Only HR/Admin can read another person's time accounts.");
    }
    const assignment = await this.assignments.selectAssignment(personId, input.assignmentId);
    const rows = await this.prisma.timeAccount.findMany({
      where: {
        personId,
        assignmentId: assignment.id,
        ...cursorWhere('periodStart', input.cursor),
      },
      orderBy: [{ periodStart: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    return cursorPage(rows, input.limit, 'periodStart', (row) => row.periodStart, accountDto);
  }

  async prepareClosingPeriod(actorId: string, closingPeriodId: string) {
    // Prepare scales with the employee population; Prisma's 5 s default is too short.
    return this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      await lockEmploymentPopulationWrites(tx);
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      // Recalculating is safe in review too; bookings are locked then.
      if (period.status !== ClosingStatus.OPEN && period.status !== ClosingStatus.REVIEW) {
        throw new ConflictException(
          'Time accounts can only be prepared while the closing period is OPEN or in REVIEW.',
        );
      }
      // No person locks: whoever writes bookings, absences or accounts of this month takes the
      // period lock, and locking everyone would stop the other months too.
      const current = await this.buildPlan(tx, period);
      const [problem] = current.problems;
      if (problem) {
        throw new ConflictException({
          code: problem.reason,
          message: `${problem.message} Appointments affected: ${current.problems.length}.`,
          personId: problem.personId,
          assignmentId: problem.assignmentId,
          appointments: namedAppointments(current.problems),
        });
      }
      const coverage = await this.loadCoverage(tx, period, current.segments);
      if (coverage.incompatible) {
        throw reconciliationRequired(
          'An existing appointment account has incompatible boundaries; split it explicitly before preparing accounts.',
        );
      }
      const overtimeOf = await approvedOvertime(
        tx,
        current.segments.map((segment) => segment.assignmentId),
      );
      const added: Prisma.TimeAccountCreateManyInput[] = [];
      let existing = 0;
      let recalculated = 0;
      for (const segment of current.segments) {
        const key = `${segment.assignmentId}|${intervalKey(segment.periodStart, segment.periodEnd)}`;
        const account = coverage.exact.get(key);
        const values = {
          targetHours: segment.targetHours,
          actualHours: segment.actualHours,
          balance: segment.balance,
        };
        if (!account) {
          const { personId, assignmentId, periodStart, periodEnd } = segment;
          added.push({
            personId,
            assignmentId,
            periodStart,
            periodEnd,
            ...values,
            overtimeHours: overtimeOf(assignmentId, periodStart, periodEnd),
          });
          continue;
        }
        existing += 1;
        if (accountMatchesCalculation(account, segment)) continue;
        recalculated += 1;
        await tx.timeAccount.update({ where: { id: account.id }, data: values });
      }
      if (added.length) await tx.timeAccount.createMany({ data: added });
      const discarded = await this.discardOutsidePlan(tx, coverage.outsidePlan);
      const created = added.length;
      await this.audit.appendAudit(
        {
          actorId,
          action: 'TIME_ACCOUNTS_PREPARED',
          entityType: 'ClosingPeriod',
          entityId: closingPeriodId,
          after: {
            created,
            existing,
            recalculated,
            discarded: discarded.map((account) => ({
              accountId: account.accountId,
              assignmentId: account.assignmentId,
              periodStart: account.periodStart.toISOString(),
              periodEnd: account.periodEnd.toISOString(),
            })),
          },
        },
        tx,
      );
      return { closingPeriodId, created, existing, discarded: discarded.length };
    }, LONG_TRANSACTION_OPTIONS);
  }

  /** Accounts nobody can have any more go, unless overtime hangs on them. */
  private async discardOutsidePlan(tx: Prisma.TransactionClient, accounts: OutsidePlanAccount[]) {
    const empty = accounts.filter((account) => account.overtimeHours === 0);
    if (!empty.length) return [];
    const waiting = await accountsWithOpenOvertime(
      tx,
      empty.map(({ accountId, ...account }) => ({ ...account, id: accountId })),
    );
    const discarded = empty.filter((account) => !waiting.has(account.accountId));
    if (discarded.length) {
      await tx.timeAccount.deleteMany({
        where: { id: { in: discarded.map((account) => account.accountId) } },
      });
    }
    return discarded;
  }

  async reviewForClosing(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<ClosingPlanReview> {
    return (await this.review(tx, period)).review;
  }

  private async review(tx: TimeAccountReadClient, period: TimeAccountClosingPeriod) {
    const plan = await this.buildPlan(tx, period);
    const coverage = await this.loadCoverage(tx, period, plan.segments);
    const missing: MissingTimeAccount[] = [...plan.problems];
    const matched: ClosingAccount[] = [];
    for (const segment of plan.segments) {
      const key = `${segment.assignmentId}|${intervalKey(segment.periodStart, segment.periodEnd)}`;
      const account = coverage.exact.get(key);
      if (account && accountMatchesCalculation(account, segment)) {
        matched.push(account);
        continue;
      }
      missing.push({
        reason: account ? 'OUTDATED_ACCOUNT' : 'NO_ACCOUNT',
        personId: segment.personId,
        assignmentId: segment.assignmentId,
        periodStart: segment.periodStart,
        periodEnd: segment.periodEnd,
      });
    }
    if (coverage.incompatible) {
      missing.push({
        reason: 'INCOMPATIBLE_ACCOUNT',
        personId: coverage.incompatible.personId,
        assignmentId: coverage.incompatible.assignmentId,
        periodStart: coverage.incompatible.periodStart,
        periodEnd: coverage.incompatible.periodEnd,
      });
    }
    const review: ClosingPlanReview = {
      missing,
      outsidePlan: coverage.outsidePlan,
      expectsBookings: plan.expectsBookings,
      expectedDays: plan.expectedDays,
    };
    return { review, matched };
  }

  async listMissingForClosing(tx: TimeAccountReadClient, period: TimeAccountClosingPeriod) {
    return (await this.reviewForClosing(tx, period)).missing;
  }

  async countMissingForClosing(tx: TimeAccountReadClient, period: TimeAccountClosingPeriod) {
    return (await this.listMissingForClosing(tx, period)).length;
  }

  async assertCompleteForClosing(tx: TimeAccountReadClient, period: TimeAccountClosingPeriod) {
    const {
      review: { missing },
      matched,
    } = await this.review(tx, period);
    if (missing.length > 0) {
      throw new ConflictException({
        code: 'MISSING_TIME_ACCOUNTS',
        message: `Prepare and reconcile every eligible appointment account before export. Accounts affected: ${missing.length}.`,
        appointments: namedAppointments(missing),
      });
    }
    return matched;
  }

  async split(user: AuthenticatedIdentity, accountId: string, payload: unknown) {
    if (user.role !== Role.HR && user.role !== Role.ADMIN) {
      throw new ForbiddenException('Only HR/Admin can split time accounts.');
    }
    const actor = await this.people.personForUser(user);
    const input = parseRequest(SplitTimeAccountSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      const initial = await tx.timeAccount.findUnique({ where: { id: accountId } });
      if (!initial) throw new NotFoundException('Time account not found.');
      const termWhere = {
        assignmentId: initial.assignmentId,
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: initial.periodEnd } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: initial.periodStart } }] },
        ],
      } satisfies Prisma.EmploymentTermWhereInput;
      const terms = await tx.employmentTerm.findMany({
        where: termWhere,
        select: { organizationUnitId: true },
      });
      const organizationUnitIds = [...new Set(terms.map((term) => term.organizationUnitId))];
      if (!organizationUnitIds.length) {
        throw reconciliationRequired(
          'The account has no effective appointment term and cannot be split safely.',
        );
      }
      await this.closingLocks.assertClosingPeriodsUnlockedForRangesInTransaction(
        organizationUnitIds.map((organizationUnitId) => ({
          actorId: actor.id,
          organizationUnitId,
          from: initial.periodStart,
          to: initial.periodEnd,
          attemptedAction: 'TIME_ACCOUNT_SPLIT',
          entityType: 'TimeAccount',
          entityId: accountId,
        })),
        tx,
      );
      await lockEmploymentPopulationWrites(tx);
      const currentOrganizationUnitIds = [
        ...new Set(
          (
            await tx.employmentTerm.findMany({
              where: termWhere,
              select: { organizationUnitId: true },
            })
          ).map((term) => term.organizationUnitId),
        ),
      ];
      if (
        currentOrganizationUnitIds.length !== organizationUnitIds.length ||
        currentOrganizationUnitIds.some((id) => !organizationUnitIds.includes(id))
      ) {
        throw new ConflictException('Appointment terms changed. Retry the split.');
      }
      await lockPersonWrites(tx, [initial.personId]);
      const account = await tx.timeAccount.findUniqueOrThrow({ where: { id: accountId } });
      if (account.updatedAt.getTime() !== new Date(input.expectedUpdatedAt).getTime()) {
        throw new ConflictException('Time account changed. Reload before splitting.');
      }
      this.validateSplitCoverage(account, input.segments);
      const waiting = await accountsWithOpenOvertime(tx, [account]);
      if (waiting.size) {
        throw new ConflictException(
          'Resolve pending overtime workflows before splitting this account.',
        );
      }
      const otherAccounts = await tx.timeAccount.findMany({
        where: {
          assignmentId: account.assignmentId,
          id: { not: account.id },
          periodStart: { lt: account.periodEnd },
          periodEnd: { gt: account.periodStart },
        },
        select: { id: true },
      });
      if (otherAccounts.length)
        throw reconciliationRequired('Replacement segments overlap another account.');
      for (const segment of input.segments) {
        await this.assignments.resolveInterval(
          account.personId,
          new Date(segment.periodStart),
          new Date(segment.periodEnd),
          account.assignmentId,
          tx,
        );
      }
      const [first, ...remaining] = input.segments;
      if (!first) throw new BadRequestException('At least two replacement segments are required.');
      const updated = await tx.timeAccount.update({
        where: { id: account.id },
        data: this.splitData(first),
      });
      const created: AccountRow[] = [];
      for (const segment of remaining) {
        created.push(
          await tx.timeAccount.create({
            data: {
              personId: account.personId,
              assignmentId: account.assignmentId,
              ...this.splitData(segment),
            },
          }),
        );
      }
      const result = [updated, ...created];
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'TIME_ACCOUNT_SPLIT',
          entityType: 'TimeAccount',
          entityId: account.id,
          before: this.auditAccount(account),
          after: { reason: input.reason, segments: result.map((row) => this.auditAccount(row)) },
          reason: input.reason,
        },
        tx,
      );
      return result.map(accountDto);
    });
  }

  /**
   * Removes a prepared account of a month that is not locked, for example one that stands in the
   * way of an end date. Preparing the month again recreates what the appointment still needs.
   */
  async discard(user: AuthenticatedIdentity, accountId: string, payload: unknown) {
    if (user.role !== Role.HR && user.role !== Role.ADMIN) {
      throw new ForbiddenException('Only HR/Admin can discard time accounts.');
    }
    const actor = await this.people.personForUser(user);
    const { reason } = parseRequest(DiscardTimeAccountSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      const initial = await tx.timeAccount.findUnique({ where: { id: accountId } });
      if (!initial) throw new NotFoundException('Time account not found.');
      // All terms: the account may reach past the last one.
      const terms = await tx.employmentTerm.findMany({
        where: { assignmentId: initial.assignmentId },
        select: { organizationUnitId: true },
      });
      await this.closingLocks.assertClosingPeriodsUnlockedForRangesInTransaction(
        [...new Set(terms.map((term) => term.organizationUnitId))].map((organizationUnitId) => ({
          actorId: actor.id,
          organizationUnitId,
          from: initial.periodStart,
          to: initial.periodEnd,
          attemptedAction: 'TIME_ACCOUNT_DISCARD',
          entityType: 'TimeAccount',
          entityId: accountId,
        })),
        tx,
      );
      await lockPersonWrites(tx, [initial.personId]);
      const account = await tx.timeAccount.findUnique({ where: { id: accountId } });
      if (!account) throw new NotFoundException('Time account not found.');
      const waiting = await accountsWithOpenOvertime(tx, [account]);
      if (waiting.size || account.overtimeHours.toNumber() !== 0) {
        throw new ConflictException({
          code: 'TIME_ACCOUNT_HAS_OVERTIME',
          message:
            'Overtime is approved or requested on this account. Decide open requests; approved overtime has to be kept.',
        });
      }
      await tx.timeAccount.delete({ where: { id: accountId } });
      await this.audit.appendAudit(
        {
          actorId: actor.id,
          action: 'TIME_ACCOUNT_DISCARDED',
          entityType: 'TimeAccount',
          entityId: accountId,
          before: this.auditAccount(account),
          reason,
        },
        tx,
      );
      return accountDto(account);
    });
  }

  private validateSplitCoverage(
    account: AccountRow,
    segments: Array<{
      periodStart: string;
      periodEnd: string;
      targetHours: number;
      actualHours: number;
      balance: number;
      overtimeHours: number;
    }>,
  ) {
    const ordered = segments.map((segment) => ({
      ...segment,
      start: new Date(segment.periodStart),
      end: new Date(segment.periodEnd),
    }));
    if (
      ordered[0]?.start.getTime() !== account.periodStart.getTime() ||
      ordered.at(-1)?.end.getTime() !== account.periodEnd.getTime() ||
      ordered.some(
        (segment, index) =>
          index > 0 && ordered[index - 1]?.end.getTime() !== segment.start.getTime(),
      )
    ) {
      throw new BadRequestException(
        'Replacement segments must contiguously cover the original interval.',
      );
    }
    const totals = {
      targetHours: roundToTwo(ordered.reduce((sum, segment) => sum + segment.targetHours, 0)),
      actualHours: roundToTwo(ordered.reduce((sum, segment) => sum + segment.actualHours, 0)),
      balance: roundToTwo(ordered.reduce((sum, segment) => sum + segment.balance, 0)),
      overtimeHours: roundToTwo(ordered.reduce((sum, segment) => sum + segment.overtimeHours, 0)),
    };
    const original = {
      targetHours: account.targetHours.toNumber(),
      actualHours: account.actualHours.toNumber(),
      balance: account.balance.toNumber(),
      overtimeHours: account.overtimeHours.toNumber(),
    };
    if (
      Object.keys(totals).some(
        (key) =>
          Math.abs(totals[key as keyof typeof totals] - original[key as keyof typeof original]) >=
          0.005,
      )
    ) {
      throw new BadRequestException(
        'Replacement segments must preserve target, actual, balance and approved overtime totals.',
      );
    }
  }

  private splitData(segment: {
    periodStart: string;
    periodEnd: string;
    targetHours: number;
    actualHours: number;
    balance: number;
    overtimeHours: number;
  }) {
    return {
      periodStart: new Date(segment.periodStart),
      periodEnd: new Date(segment.periodEnd),
      targetHours: segment.targetHours,
      actualHours: segment.actualHours,
      balance: segment.balance,
      overtimeHours: segment.overtimeHours,
    };
  }

  private auditAccount(account: AccountRow) {
    return {
      id: account.id,
      assignmentId: account.assignmentId,
      periodStart: account.periodStart.toISOString(),
      periodEnd: account.periodEnd.toISOString(),
      targetHours: account.targetHours.toNumber(),
      actualHours: account.actualHours.toNumber(),
      balance: account.balance.toNumber(),
      overtimeHours: account.overtimeHours.toNumber(),
    };
  }

  private async loadCoverage(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
    segments: PlannedSegment[],
  ) {
    const accounts = await tx.timeAccount.findMany({
      where: {
        periodStart: { lte: period.periodEnd },
        periodEnd: { gte: period.periodStart },
        ...(period.organizationUnitId
          ? {
              assignment: {
                terms: { some: { organizationUnitId: period.organizationUnitId } },
              },
            }
          : {}),
      },
    });
    const exact = new Map<string, AccountRow>();
    let incompatible: AccountRow | null = null;
    const unplanned: AccountRow[] = [];
    const segmentsByAssignment = new Map<string, PlannedSegment[]>();
    for (const segment of segments) {
      const list = segmentsByAssignment.get(segment.assignmentId) ?? [];
      list.push(segment);
      segmentsByAssignment.set(segment.assignmentId, list);
    }
    for (const account of accounts) {
      const key = `${account.assignmentId}|${intervalKey(account.periodStart, account.periodEnd)}`;
      const own = segmentsByAssignment.get(account.assignmentId) ?? [];
      const expected = own.find(
        (segment) =>
          segment.periodStart.getTime() === account.periodStart.getTime() &&
          segment.periodEnd.getTime() === account.periodEnd.getTime(),
      );
      if (expected) exact.set(key, account);
      else if (own.some((segment) => intervalsOverlap(account, segment))) {
        incompatible ??= account;
      } else if (
        account.periodStart >= period.periodStart &&
        account.periodEnd <= period.periodEnd
      ) {
        unplanned.push(account);
      }
    }
    const outsidePlan = await this.withoutAppointment(tx, period, unplanned);
    return { exact, incompatible, outsidePlan };
  }

  /**
   * Of the accounts this plan does not contain, those no unit's plan contains either: the
   * appointment ended before, or records no time on these days.
   */
  private async withoutAppointment(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
    accounts: AccountRow[],
  ): Promise<OutsidePlanAccount[]> {
    if (!accounts.length) return [];
    const periodEndExclusive = inclusivePeriodEndToExclusive(period.periodEnd);
    const assignments = await tx.employmentAssignment.findMany({
      where: { id: { in: accounts.map((account) => account.assignmentId) } },
      include: { terms: true },
    });
    const byId = new Map(assignments.map((assignment) => [assignment.id, assignment]));
    return accounts
      .filter((account) => {
        const assignment = byId.get(account.assignmentId);
        if (!assignment) return false;
        const from = Math.max(
          account.periodStart.getTime(),
          assignment.employmentStartDate?.getTime() ?? -Infinity,
        );
        const to = Math.min(
          inclusivePeriodEndToExclusive(account.periodEnd).getTime(),
          assignment.employmentEndDate
            ? assignment.employmentEndDate.getTime() + 86_400_000
            : periodEndExclusive.getTime(),
        );
        return !assignment.terms.some(
          (term) =>
            term.recordsTime !== false &&
            Math.max(from, term.effectiveFrom?.getTime() ?? -Infinity) <
              Math.min(to, term.effectiveTo?.getTime() ?? Infinity),
        );
      })
      .map((account) => ({
        accountId: account.id,
        personId: account.personId,
        assignmentId: account.assignmentId,
        periodStart: account.periodStart,
        periodEnd: account.periodEnd,
        overtimeHours: account.overtimeHours.toNumber(),
      }));
  }

  private async buildPlan(
    tx: TimeAccountReadClient,
    period: TimeAccountClosingPeriod,
  ): Promise<
    Omit<ClosingPlanReview, 'missing' | 'outsidePlan'> & {
      segments: PlannedSegment[];
      problems: MissingTimeAccount[];
    }
  > {
    const assignments = await tx.employmentAssignment.findMany({
      where: planAssignmentWhere(period),
      include: {
        terms: {
          where: {
            AND: [
              { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: period.periodEnd } }] },
              { OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.periodStart } }] },
            ],
          },
          include: { holidayCalendar: true },
          orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        },
      },
      orderBy: [{ personId: 'asc' }, { id: 'asc' }],
    });
    const periodEndExclusive = inclusivePeriodEndToExclusive(period.periodEnd);
    const problems: MissingTimeAccount[] = [];
    const expectsBookings = new Set<string>();
    const expectedDays = new Map<string, string[]>();
    // An appointment that cannot be planned is still one that should have bookings.
    const expectAnyway = (assignment: (typeof assignments)[number]) => {
      if (!assignment.terms.length || assignment.terms.some((term) => term.recordsTime !== false)) {
        expectsBookings.add(assignment.id);
      }
    };
    const planned = assignments.flatMap((assignment) => {
      const terms = planOrProblem(problems, assignment, period, () => {
        const employmentStart = assignment.employmentStartDate ?? period.periodStart;
        const employmentEnd = assignment.employmentEndDate
          ? new Date(assignment.employmentEndDate.getTime() + 86_400_000)
          : periodEndExclusive;
        const assignmentStart = new Date(
          Math.max(period.periodStart.getTime(), employmentStart.getTime()),
        );
        const assignmentEnd = new Date(
          Math.min(periodEndExclusive.getTime(), employmentEnd.getTime()),
        );
        const termSegments = assignment.terms
          .map((term) => ({
            term,
            start: new Date(
              Math.max(assignmentStart.getTime(), term.effectiveFrom?.getTime() ?? -Infinity),
            ),
            end: new Date(
              Math.min(assignmentEnd.getTime(), term.effectiveTo?.getTime() ?? Infinity),
            ),
          }))
          .filter((segment) => segment.start < segment.end);
        let coverageCursor = assignmentStart;
        for (const segment of termSegments) {
          if (segment.start.getTime() !== coverageCursor.getTime()) {
            throw reconciliationRequired(
              segment.start < coverageCursor
                ? 'Appointment terms overlap inside the closing period.'
                : 'Appointment terms do not continuously cover the closing period.',
            );
          }
          coverageCursor = segment.end;
        }
        if (coverageCursor.getTime() !== assignmentEnd.getTime()) {
          throw reconciliationRequired(
            'Appointment terms do not continuously cover the closing period.',
          );
        }
        return termSegments;
      });
      if (!terms) expectAnyway(assignment);
      return terms ? [{ assignment, termSegments: terms }] : [];
    });
    if (!planned.length) return { segments: [], problems, expectsBookings, expectedDays };
    const assignmentIds = planned.map(({ assignment }) => assignment.id);
    const [bookings, absences] = await Promise.all([
      tx.booking.findMany({
        where: {
          assignmentId: { in: assignmentIds },
          endTime: { not: null, gt: boundaryInstant(period.periodStart) },
          startTime: { lt: boundaryInstant(periodEndExclusive) },
          timeType: { category: { in: [...WORKING_TIME_CATEGORIES] } },
        },
        select: { personId: true, assignmentId: true, startTime: true, endTime: true },
      }),
      tx.absence.findMany({
        where: {
          assignmentId: { in: assignmentIds },
          status: AbsenceStatus.APPROVED,
          startDate: { lt: periodEndExclusive },
          // Absence dates are UTC midnights; a day of slack keeps a partial first day.
          endDate: { gte: new Date(period.periodStart.getTime() - 86_400_000) },
        },
        select: {
          personId: true,
          assignmentId: true,
          type: true,
          startDate: true,
          endDate: true,
        },
      }),
    ]);
    const bookingsByAppointment = groupByAppointment(bookings);
    const absencesByAppointment = groupByAppointment(absences);
    const segments: PlannedSegment[] = [];
    // Thousands of appointments share a few schedules; each is walked through only once.
    const daysBySchedule = new Map<string, string[]>();
    const plannedDays = (
      term: (typeof planned)[number]['termSegments'][number]['term'],
      from: Date,
      to: Date,
    ) => {
      const key = [
        term.holidayCalendarId,
        term.workingDays,
        String(term.weeklyHours),
        String(term.dailyTargetHours),
        term.recordsTime,
        from.getTime(),
        to.getTime(),
      ].join('|');
      let days = daysBySchedule.get(key);
      if (!days) {
        days = [];
        for (let at = from.getTime(); at < to.getTime(); at += 86_400_000) {
          const date = new Date(at).toISOString().slice(0, 10);
          if (targetHoursForDay(term, date) > 0) days.push(date);
        }
        daysBySchedule.set(key, days);
      }
      return days;
    };
    for (const { assignment, termSegments } of planned) {
      const key = `${assignment.personId}|${assignment.id}`;
      const appointmentBookings = bookingsByAppointment.get(key) ?? [];
      const appointmentAbsences = absencesByAppointment.get(key) ?? [];
      const own = planOrProblem(problems, assignment, period, () =>
        termSegments
          // Exempt days are neither planned nor stored: no balance, warning or payroll row.
          .filter(
            ({ term }) =>
              term.recordsTime !== false &&
              (!period.organizationUnitId || term.organizationUnitId === period.organizationUnitId),
          )
          .map(({ term, start, end: calculationEnd }) => ({
            term,
            start,
            calculationEnd,
            targetHours: targetHoursForInterval(
              term,
              start,
              calculationEnd,
              appointmentAbsences,
              appointmentBookings,
            ),
          })),
      );
      if (!own) {
        expectAnyway(assignment);
        continue;
      }
      const days: string[] = [];
      for (const { term, start, calculationEnd, targetHours } of own) {
        const end =
          calculationEnd.getTime() === periodEndExclusive.getTime()
            ? period.periodEnd
            : calculationEnd;
        const actualHours = actualHoursForInterval(
          appointmentBookings,
          boundaryInstant(start),
          boundaryInstant(calculationEnd),
        );
        segments.push({
          personId: assignment.personId,
          assignmentId: assignment.id,
          periodStart: start,
          periodEnd: end,
          calculationEnd,
          targetHours,
          actualHours,
          balance: roundToTwo(actualHours - targetHours),
        });
        if (targetHours > 0) expectsBookings.add(assignment.id);
        days.push(...plannedDays(term, start, calculationEnd));
      }
      if (days.length) expectedDays.set(assignment.id, days);
    }
    return { segments, problems, expectsBookings, expectedDays };
  }
}
