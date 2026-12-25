/** Calculates appointment-scoped leave entitlement, usage, and carry-over, year by year. */
import { currentTermWhere } from '../../application/authorization/current-staff.js';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { LeaveBalanceQuerySchema, LeavePreviewQuerySchema } from '@cueq/contracts';
import {
  AbsenceStatus,
  AbsenceType,
  Role,
  type EmploymentAssignment,
  type Prisma,
} from '@cueq/database';
import {
  AssignmentLeaveLedgerError,
  calculateAssignmentLeaveLedger,
  countAssignmentWorkingDays,
  parseDateOnly,
  type AssignmentLeaveCalculationPolicy,
  type AssignmentLeaveSegment,
} from '@cueq/domain';
import { LeaveRuleSchema, type LeaveRule } from '@cueq/policy';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import {
  AssignmentHelper,
  HR_LIKE_ROLES,
  PersonHelper,
  requiredHolidays,
} from '../people/public.js';
import { berlinDate } from './absence-calendar.query.js';

type Term = Prisma.EmploymentTermGetPayload<{
  include: { employmentGroup: true; holidayCalendar: true; workTimeModel: true };
}>;
type YearBounds = { from: string; to: string };
type Leave = { startDate: Date; endDate: Date };
type RecordedLeave = Leave & { status: AbsenceStatus };

function roundDays(days: number): number {
  return Math.round(days * 100) / 100;
}

function dayAfter(date: string): string {
  return dateOnly(new Date(Date.parse(date) + 86_400_000));
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function yearBounds(year: number): YearBounds {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

function maxDate(...values: string[]): string {
  return values.reduce((maximum, value) => (value > maximum ? value : maximum));
}

function minDate(...values: string[]): string {
  return values.reduce((minimum, value) => (value < minimum ? value : minimum));
}

function assignmentBounds(
  assignment: { employmentStartDate: Date | null; employmentEndDate: Date | null },
  year: number,
): YearBounds | null {
  const yearRange = yearBounds(year);
  const from = assignment.employmentStartDate
    ? maxDate(yearRange.from, dateOnly(assignment.employmentStartDate))
    : yearRange.from;
  const to = assignment.employmentEndDate
    ? minDate(yearRange.to, dateOnly(assignment.employmentEndDate))
    : yearRange.to;
  return from <= to ? { from, to } : null;
}

function termDateBounds(term: Term): YearBounds {
  return {
    from: term.effectiveFrom ? dateOnly(term.effectiveFrom) : '0000-01-01',
    to: term.effectiveTo ? dateOnly(new Date(term.effectiveTo.getTime() - 1)) : '9999-12-31',
  };
}

function leaveRule(term: Term): LeaveRule {
  const parsed = LeaveRuleSchema.safeParse(term.employmentGroup.leavePolicy);
  if (!parsed.success) {
    throw new ConflictException({
      code: 'LEAVE_POLICY_INVALID',
      message: 'Appointment leave policy is missing or invalid.',
    });
  }
  return parsed.data;
}

function isCalculationPolicy(value: unknown): value is AssignmentLeaveCalculationPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const policy = value as Record<string, unknown>;
  return (
    policy.proration === 'CALENDAR_DAYS' &&
    (policy.partTimeBasis === 'WEEKLY_HOURS' || policy.partTimeBasis === 'WORKING_DAYS') &&
    policy.rounding === 'TWO_DECIMALS_AT_TOTAL' &&
    (policy.carryOverPolicyAt === 'YEAR_START' ||
      policy.carryOverPolicyAt === 'YEAR_END' ||
      policy.carryOverPolicyAt === 'AS_OF')
  );
}

function termChangePolicy(terms: Term[]): AssignmentLeaveCalculationPolicy | undefined {
  const configured = terms.flatMap((term) => {
    const raw = term.employmentGroup.leavePolicy;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const candidate = (raw as Record<string, unknown>).termChanges;
    if (candidate === undefined) return [];
    if (!isCalculationPolicy(candidate)) {
      throw new ConflictException({
        code: 'LEAVE_CALCULATION_POLICY_INVALID',
        message: 'Appointment term-change leave policy is incomplete or unsupported.',
      });
    }
    return [candidate];
  });
  const selected = configured[0];
  if (selected && configured.some((policy) => !isDeepStrictEqual(policy, selected))) {
    throw new ConflictException({
      code: 'LEAVE_CALCULATION_POLICY_CONFLICT',
      message: 'Appointment terms specify conflicting leave calculation policies.',
    });
  }
  return selected;
}

function leaveSegments(terms: Term[], bounds: YearBounds): AssignmentLeaveSegment[] {
  return terms.flatMap((term) => {
    const termBounds = termDateBounds(term);
    const from = maxDate(bounds.from, termBounds.from);
    const to = minDate(bounds.to, termBounds.to);
    if (from > to) return [];
    const weeklyHours = Number(term.weeklyHours ?? term.workTimeModel?.weeklyHours);
    if (!Number.isFinite(weeklyHours)) {
      throw new ConflictException({
        code: 'LEAVE_WEEKLY_HOURS_REQUIRED',
        message: 'Appointment term requires a weekly-hours snapshot for leave calculation.',
      });
    }
    return [{ from, to, weeklyHours, workingDays: term.workingDays, rule: leaveRule(term) }];
  });
}

function termsForBounds(terms: Term[], bounds: YearBounds): Term[] {
  return terms.filter((term) => {
    const termBounds = termDateBounds(term);
    return termBounds.from <= bounds.to && termBounds.to >= bounds.from;
  });
}

/** One entry per leave and ledger year, dated with its first day, split at the as-of date. */
function leaveUsage(
  absences: Leave[],
  terms: Term[],
  bounds: YearBounds,
  asOfDate: string,
): Array<{ date: string; days: number; daysAhead: number }> {
  return absences.flatMap((absence) => {
    const first = maxDate(bounds.from, dateOnly(absence.startDate));
    let days = 0;
    let daysAhead = 0;
    for (const term of terms) {
      const termBounds = termDateBounds(term);
      const from = maxDate(first, termBounds.from);
      const to = minDate(bounds.to, dateOnly(absence.endDate), termBounds.to);
      if (from > to) continue;
      const count = (start: string) =>
        start > to
          ? 0
          : countAssignmentWorkingDays({
              startDate: start,
              endDate: to,
              workingDays: term.workingDays,
              holidayDates: requiredHolidays(term.holidayCalendar, start, to),
            });
      days += count(from);
      daysAhead += count(maxDate(from, dayAfter(asOfDate)));
    }
    return days > 0 ? [{ date: first, days, daysAhead }] : [];
  });
}

/**
 * The first year of the chain: the opening balance of the appointment, else the first year cueq
 * knows something about. Without that limit, years before cueq would count as years without leave.
 */
function firstLeaveYear(
  assignment: EmploymentAssignment,
  targetYear: number,
  recordedYears: number[],
): number {
  const opening = assignment.openingLeaveYear;
  if (opening !== null && opening <= targetYear) return opening;
  const began = assignment.employmentStartDate?.getUTCFullYear() ?? -Infinity;
  const known = Math.min(assignment.createdAt.getUTCFullYear(), ...recordedYears);
  return Math.min(Math.max(began, known), targetYear);
}

@Injectable()
export class LeaveBalanceHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
  ) {}

  private defaultAsOfDate(targetYear: number): string {
    const today = berlinDate();
    const currentYear = Number(today.slice(0, 4));
    if (targetYear === currentYear) return today;
    // Nothing of a future year is used yet, everything of a past one is.
    return targetYear > currentYear ? `${targetYear}-01-01` : `${targetYear}-12-31`;
  }

  private resolveAsOf(targetYear: number, asOfDate?: string) {
    const resolvedAsOfDate = asOfDate ?? this.defaultAsOfDate(targetYear);
    let asOf: Date;
    try {
      asOf = parseDateOnly(resolvedAsOfDate);
    } catch {
      throw new BadRequestException('Invalid asOfDate.');
    }
    if (asOf.getUTCFullYear() !== targetYear) {
      throw new BadRequestException('asOfDate must be within the requested year.');
    }
    return { asOf, resolvedAsOfDate };
  }

  private calculate(input: {
    year: number;
    asOfDate: string;
    bounds: YearBounds;
    assignment: EmploymentAssignment;
    terms: Term[];
    absences: Leave[];
    adjustments: Array<{ year: number; deltaDays: Prisma.Decimal }>;
    priorYearCarryOverDays: number;
  }) {
    try {
      const terms = termsForBounds(input.terms, input.bounds);
      const segments = leaveSegments(terms, input.bounds);
      return calculateAssignmentLeaveLedger({
        year: input.year,
        asOfDate: input.asOfDate,
        workTimeModelWeeklyHours: segments[0]?.weeklyHours ?? 0,
        employmentStartDate: input.assignment.employmentStartDate
          ? dateOnly(input.assignment.employmentStartDate)
          : undefined,
        employmentEndDate: input.assignment.employmentEndDate
          ? dateOnly(input.assignment.employmentEndDate)
          : undefined,
        priorYearCarryOverDays: input.priorYearCarryOverDays,
        annualLeaveUsage: leaveUsage(input.absences, terms, input.bounds, input.asOfDate),
        adjustments: input.adjustments.map((entry) => ({
          year: entry.year,
          deltaDays: Number(entry.deltaDays),
        })),
        segments,
        calculationPolicy: termChangePolicy(terms),
      });
    } catch (error) {
      if (error instanceof AssignmentLeaveLedgerError) {
        throw new ConflictException({ code: error.code, message: error.message });
      }
      throw error;
    }
  }

  /**
   * Calculates every year from the first one on; each result at 31 December is carried into the
   * next year, overdrawn days included. A previewed range replaces a record of the same dates.
   */
  private async balanceOf(
    assignment: EmploymentAssignment,
    targetYear: number,
    asOfDate: string,
    preview?: { range: Leave; counted: boolean },
  ) {
    if (!assignmentBounds(assignment, targetYear)) {
      throw new BadRequestException('Appointment does not overlap the requested year.');
    }
    const rangeTo = new Date(`${targetYear + 1}-01-01T00:00:00.000Z`);
    const [recorded, adjustments] = await Promise.all([
      this.prisma.absence.findMany({
        where: {
          personId: assignment.personId,
          assignmentId: assignment.id,
          status: { in: [AbsenceStatus.APPROVED, AbsenceStatus.REQUESTED] },
          type: AbsenceType.ANNUAL_LEAVE,
          startDate: { lt: rangeTo },
        },
        orderBy: { startDate: 'asc' },
      }),
      this.prisma.leaveAdjustment.findMany({
        where: {
          personId: assignment.personId,
          assignmentId: assignment.id,
          year: { lte: targetYear },
        },
      }),
    ]);
    const startYear = firstLeaveYear(assignment, targetYear, [
      ...recorded.map((entry) => entry.startDate.getUTCFullYear()),
      ...adjustments.map((entry) => entry.year),
    ]);
    const rangeFrom = new Date(`${startYear}-01-01T00:00:00.000Z`);
    const terms = await this.prisma.employmentTerm.findMany({
      where: {
        assignmentId: assignment.id,
        AND: [
          { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: rangeTo } }] },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gt: rangeFrom } }] },
        ],
      },
      include: { employmentGroup: true, holidayCalendar: true, workTimeModel: true },
      orderBy: [{ effectiveFrom: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: 201,
    });
    if (terms.length > 200) {
      throw new BadRequestException('Leave balance spans more than 200 appointment terms.');
    }
    // A preview of an existing request must not count it a second time.
    const absences: RecordedLeave[] = preview
      ? [
          ...recorded.filter(
            (entry) =>
              entry.startDate.getTime() !== preview.range.startDate.getTime() ||
              entry.endDate.getTime() !== preview.range.endDate.getTime(),
          ),
          ...(preview.counted ? [{ ...preview.range, status: AbsenceStatus.APPROVED }] : []),
        ]
      : recorded;
    const approved = absences.filter((entry) => entry.status === AbsenceStatus.APPROVED);

    let carried =
      startYear === assignment.openingLeaveYear ? Number(assignment.openingLeaveDays) : 0;
    for (let year = startYear; year < targetYear; year += 1) {
      const bounds = assignmentBounds(assignment, year);
      if (!bounds) continue;
      carried = this.calculate({
        year,
        asOfDate: `${year}-12-31`,
        bounds,
        assignment,
        terms,
        absences: approved,
        adjustments,
        priorYearCarryOverDays: carried,
      }).remainingDays;
    }
    const bounds = assignmentBounds(assignment, targetYear) as YearBounds;
    const calculation = this.calculate({
      year: targetYear,
      asOfDate,
      bounds,
      assignment,
      terms,
      absences: approved,
      adjustments,
      priorYearCarryOverDays: carried,
    });
    const requested = roundDays(
      leaveUsage(
        absences.filter((entry) => entry.status === AbsenceStatus.REQUESTED),
        termsForBounds(terms, bounds),
        bounds,
        asOfDate,
      ).reduce((sum, entry) => sum + entry.days, 0),
    );

    return {
      personId: assignment.personId,
      assignmentId: assignment.id,
      year: targetYear,
      asOfDate,
      entitlement: calculation.entitlementDays,
      used: calculation.usedDays,
      planned: calculation.plannedDays,
      requested,
      remaining: calculation.remainingDays,
      available: roundDays(calculation.remainingDays - calculation.plannedDays - requested),
      carriedOver: calculation.carriedOverDays,
      carriedOverUsed: calculation.carriedOverUsedDays,
      carriedOverRemaining: calculation.carriedOverRemainingDays,
      carryOverDeadline: calculation.carryOverDeadline,
      forfeited: calculation.forfeitedDays,
      adjustments: calculation.adjustmentsDays,
      // The appointment began before the first year cueq knows about.
      openingBalanceMissing:
        assignment.openingLeaveYear === null &&
        (assignment.employmentStartDate?.getUTCFullYear() ?? -Infinity) < startYear,
    };
  }

  private async balanceForPerson(
    personId: string,
    year?: number,
    asOfDate?: string,
    assignmentId?: string,
  ) {
    const targetYear = year ?? Number(berlinDate().slice(0, 4));
    const { asOf, resolvedAsOfDate } = this.resolveAsOf(targetYear, asOfDate);
    const assignment = await this.assignmentHelper.selectAssignment(
      personId,
      assignmentId,
      undefined,
      assignmentId ? undefined : asOf,
    );
    return this.balanceOf(assignment, targetYear, resolvedAsOfDate);
  }

  /**
   * Whose balance may be read: one's own, any for HR, and for a team lead the appointment that
   * belongs to the lead's unit today.
   */
  private async readScope(user: AuthenticatedIdentity, personId?: string, assignmentId?: string) {
    const actor = await this.personHelper.personForUser(user);
    if (!personId || personId === actor.id) return { personId: actor.id, assignmentId };
    if (HR_LIKE_ROLES.has(user.role)) return { personId, assignmentId };
    const term =
      user.role === Role.TEAM_LEAD
        ? await this.prisma.employmentTerm.findFirst({
            where: {
              assignmentId,
              organizationUnitId: actor.organizationUnitId,
              AND: [{ assignment: { personId } }, currentTermWhere()],
            },
            select: { assignmentId: true },
          })
        : null;
    if (!term) {
      throw new ForbiddenException(
        'Only HR and the current approver may see the leave balance of another person.',
      );
    }
    return { personId, assignmentId: term.assignmentId };
  }

  async leaveBalance(
    user: AuthenticatedIdentity,
    year?: number,
    asOfDate?: string,
    assignmentId?: string,
  ) {
    const person = await this.personHelper.personForUser(user);
    return this.balanceForPerson(person.id, year, asOfDate, assignmentId);
  }

  async balanceFor(user: AuthenticatedIdentity, query: unknown) {
    const input = parseRequest(LeaveBalanceQuerySchema, query);
    const scope = await this.readScope(user, input.personId, input.assignmentId);
    return this.balanceForPerson(scope.personId, input.year, input.asOfDate, scope.assignmentId);
  }

  /** What a range would cost and what would be left; it never blocks a request. */
  async preview(user: AuthenticatedIdentity, query: unknown) {
    const input = parseRequest(LeavePreviewQuerySchema, query);
    const scope = await this.readScope(user, input.personId, input.assignmentId);
    const startDate = new Date(`${input.startDate}T00:00:00.000Z`);
    const endDate = new Date(`${input.endDate}T00:00:00.000Z`);
    // The same resolution as on creation, so the preview counts the days the request would store.
    const { assignment, term } = await this.assignmentHelper.resolveInterval(
      scope.personId,
      startDate,
      new Date(endDate.getTime() + 86_400_000),
      scope.assignmentId,
    );
    const years = [];
    for (let year = startDate.getUTCFullYear(); year <= endDate.getUTCFullYear(); year += 1) {
      const from = maxDate(input.startDate, `${year}-01-01`);
      const to = minDate(input.endDate, `${year}-12-31`);
      const asOfDate = this.defaultAsOfDate(year);
      const range = { startDate, endDate };
      const without = await this.balanceOf(assignment, year, asOfDate, { range, counted: false });
      const after = await this.balanceOf(assignment, year, asOfDate, { range, counted: true });
      years.push({
        year,
        days: countAssignmentWorkingDays({
          startDate: from,
          endDate: to,
          workingDays: term.workingDays,
          holidayDates: requiredHolidays(term.holidayCalendar, from, to),
        }),
        available: without.available,
        availableAfter: after.available,
      });
    }
    return {
      personId: scope.personId,
      assignmentId: assignment.id,
      startDate: input.startDate,
      endDate: input.endDate,
      days: years.reduce((sum, entry) => sum + entry.days, 0),
      years,
    };
  }
}
