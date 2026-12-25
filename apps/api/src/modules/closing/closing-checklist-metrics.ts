/** Queries transaction-scoped data for deterministic closing-checklist metrics. */
import {
  AbsenceStatus,
  Role,
  RosterStatus,
  WorkflowStatus,
  WorkflowType,
  type ClosingStatus,
} from '@cueq/database';
import { WORKING_TIME_CATEGORIES, type ChecklistFinding } from '@cueq/domain';
import { BookingRequestPayloadSchema, OvertimeApprovalPayloadSchema } from '@cueq/contracts';
import { periodInstants } from '../../application/time/month-boundaries.js';
import { currentPeople } from '../../application/authorization/effective-unit.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import {
  buildRosterPlanVsActualFromBookings,
  rosterWindow,
  type PlanVsActualBooking,
  type RosterWithPlanShifts,
} from '../../application/roster/plan-vs-actual-coverage.js';
import {
  calculateClosingBookingMetrics,
  type ClosingChecklistBooking,
  type ClosingTimeThresholds,
} from './closing-checklist-rules.js';
import { averageWorkingTimeFindings } from './closing-average-hours.js';
import { closingBalanceAnomalyHours } from './closing-config.js';
import { berlinDate, overtimeInstant, type TimeAccountsPort } from '../attendance/public.js';

export type ClosingDb = Pick<
  PrismaService,
  | '$queryRaw'
  | 'closingPeriod'
  | 'employmentAssignment'
  | 'employmentTerm'
  | 'person'
  | 'booking'
  | 'absence'
  | 'workflowInstance'
  | 'roster'
  | 'timeAccount'
  | 'timeThresholdPolicy'
  | 'domainEventOutbox'
>;

/** Days around the period that rest and weekly limits need to be judged at its edges. */
const EDGE_MS = 7 * 86_400_000;

export type ChecklistPeriod = {
  id: string;
  status: ClosingStatus;
  organizationUnitId: string | null;
  periodStart: Date;
  periodEnd: Date;
};

/** Computes all counts and all findings; capping and names are up to the caller. */
export async function calculateClosingChecklistMetrics(
  db: ClosingDb,
  period: ChecklistPeriod,
  getThresholdsAt: (instant: Date) => Promise<ClosingTimeThresholds>,
  timeAccounts: Pick<TimeAccountsPort, 'reviewForClosing'>,
  now: Date = new Date(),
) {
  const [population, thresholds, plan] = await Promise.all([
    closingPopulation(db, period),
    getThresholdsAt(period.periodStart),
    timeAccounts.reviewForClosing(db, period),
  ]);
  const { bookings, absences } = await closingBookingsAndAbsences(db, period, population);
  const terms = await termLookup(
    db,
    [...population.assignmentIds, ...bookings.map((booking) => booking.assignmentId)],
    new Date(period.periodStart.getTime() - EDGE_MS),
    new Date(period.periodEnd.getTime() + EDGE_MS),
  );
  // True when the appointment belongs to the period's unit at that instant (always if global).
  const inUnit = (assignmentId: string, at: Date) =>
    !period.organizationUnitId ||
    terms.at(assignmentId, at)?.organizationUnitId === period.organizationUnitId;
  // An absence concerns every unit the appointment belongs to on one of its days in the period.
  const absentInUnit = (absence: { assignmentId: string; startDate: Date; endDate: Date }) => {
    if (!period.organizationUnitId) return true;
    const first = absence.startDate > period.periodStart ? absence.startDate : period.periodStart;
    const last = absence.endDate < period.periodEnd ? absence.endDate : period.periodEnd;
    return terms
      .of(absence.assignmentId)
      .some(
        (term) =>
          term.organizationUnitId === period.organizationUnitId &&
          (!term.effectiveFrom || term.effectiveFrom <= last) &&
          (!term.effectiveTo || term.effectiveTo > first),
      );
  };
  const exempt = exemptFromRecording(period, population, terms.of);
  const recording = {
    personIds: population.personIds.filter((id) => !exempt.personIds.has(id)),
    assignmentIds: population.assignmentIds.filter((id) => !exempt.assignmentIds.has(id)),
  };

  const bookingMetrics = await calculateClosingBookingMetrics({
    periodId: period.id,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    thresholds,
    bookings,
    appointments: population.appointments,
    absences: absences.filter(absentInUnit),
    plan,
    today: berlinDate(now),
    inUnit: (booking) => inUnit(booking.assignmentId, booking.startTime),
    recordsTime: (booking) =>
      terms.at(booking.assignmentId, booking.startTime)?.recordsTime !== false,
  });
  const { findings: bookingFindings, ...bookingCounts } = bookingMetrics;
  const [requests, rosterMismatches, balanceAnomalies, averages, leadless] = await Promise.all([
    openRequestCounts(db, period, population.appointments, bookings, absentInUnit),
    rosterMismatchCount(db, period, exempt.personIds),
    balanceAnomalyCount(db, period, recording.assignmentIds, inUnit),
    averageWorkingTimeFindings(db, period, recording),
    leadlessUnitFindings(db, period),
  ]);
  const { openCorrectionFindings, openOvertimeFindings, ...requestCounts } = requests;
  const findings: Record<string, ChecklistFinding[]> = {
    ...bookingFindings,
    MISSING_TIME_ACCOUNTS: plan.missing.map(
      (account): ChecklistFinding => ({
        reason: account.reason,
        message:
          account.message ??
          MISSING_ACCOUNT_MESSAGES[account.reason as keyof typeof MISSING_ACCOUNT_MESSAGES],
        personId: account.personId,
        assignmentId: account.assignmentId,
        from: account.periodStart.toISOString(),
        to: account.periodEnd.toISOString(),
      }),
    ),
    TIME_ACCOUNTS_OUTSIDE_PLAN: plan.outsidePlan.map((account) => ({
      reason: 'ACCOUNT_OUTSIDE_PLAN',
      message:
        'No appointment records time for this account. Preparing removes it unless overtime is approved on it or requested.',
      personId: account.personId,
      assignmentId: account.assignmentId,
      from: account.periodStart.toISOString(),
      to: account.periodEnd.toISOString(),
    })),
    OPEN_CORRECTIONS: openCorrectionFindings,
    OPEN_OVERTIME: openOvertimeFindings,
    NO_UNIT_LEAD: leadless,
    WORKING_TIME_WARNINGS: [...averages, ...bookingFindings.WORKING_TIME_WARNINGS],
  };
  return {
    metrics: {
      ...bookingCounts,
      ...requestCounts,
      workingTimeWarnings: bookingCounts.workingTimeWarnings + averages.length,
      rosterMismatches,
      balanceAnomalies,
      missingTimeAccounts: plan.missing.length,
      accountsOutsidePlan: plan.outsidePlan.length,
      unitsWithoutLead: leadless.length,
    },
    findings,
  };
}

/** HR should learn before the cut-off that nobody can give a unit's lead sign-off. */
async function leadlessUnitFindings(
  db: ClosingDb,
  { organizationUnitId }: ChecklistPeriod,
): Promise<ChecklistFinding[]> {
  if (!organizationUnitId) return [];
  const leads = await currentPeople(db, { roles: [Role.TEAM_LEAD], organizationUnitId });
  if (leads.length) return [];
  return [
    {
      reason: 'NO_UNIT_LEAD',
      message: 'This unit has no team lead. HR has to sign off for the lead, with a reason.',
    },
  ];
}

const MISSING_ACCOUNT_MESSAGES = {
  NO_ACCOUNT: 'No time account exists for this appointment interval.',
  OUTDATED_ACCOUNT: 'The stored time account no longer matches the recalculated hours.',
  INCOMPATIBLE_ACCOUNT:
    'An existing time account has boundaries incompatible with the appointment.',
} as const;

/** Adds `personName` to every finding with a person id using one batched person lookup. */
export async function withPersonNames(
  db: ClosingDb,
  findings: Record<string, ChecklistFinding[]>,
): Promise<Record<string, ChecklistFinding[]>> {
  const personIds = [
    ...new Set(
      Object.values(findings).flatMap((list) =>
        list.flatMap((finding) => (finding.personId ? [finding.personId] : [])),
      ),
    ),
  ];
  if (personIds.length === 0) return findings;

  const people = await db.person.findMany({
    where: { id: { in: personIds } },
    select: { id: true, firstName: true, lastName: true },
  });
  const names = new Map(
    people.map((person) => [person.id, `${person.firstName} ${person.lastName}`]),
  );
  return Object.fromEntries(
    Object.entries(findings).map(([code, list]) => [
      code,
      list.map((finding) => {
        const personName = finding.personId ? names.get(finding.personId) : undefined;
        return personName ? { ...finding, personName } : finding;
      }),
    ]),
  );
}

/**
 * Loads the terms of many appointments in one query and resolves the term of an instant in memory,
 * instead of one term query per booking or absence.
 */
async function termLookup(db: ClosingDb, assignmentIds: Iterable<string>, from: Date, to: Date) {
  const ids = [...new Set(assignmentIds)];
  const terms = ids.length
    ? await db.employmentTerm.findMany({
        where: {
          assignmentId: { in: ids },
          AND: [
            { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: to } }] },
            { OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }] },
          ],
        },
        select: {
          assignmentId: true,
          organizationUnitId: true,
          effectiveFrom: true,
          effectiveTo: true,
          recordsTime: true,
        },
      })
    : [];
  const byAssignment = new Map<string, typeof terms>();
  for (const term of terms) {
    const list = byAssignment.get(term.assignmentId) ?? [];
    list.push(term);
    byAssignment.set(term.assignmentId, list);
  }
  const of = (assignmentId: string) => byAssignment.get(assignmentId) ?? [];
  return {
    of,
    at: (assignmentId: string, instant: Date) => {
      // Records that start before the window count with the term in effect at its start.
      const at = instant < from ? from : instant;
      return of(assignmentId).find(
        (term) =>
          (!term.effectiveFrom || term.effectiveFrom <= at) &&
          (!term.effectiveTo || at < term.effectiveTo),
      );
    },
  };
}

type ClosingPopulation = {
  personIds: string[];
  assignmentIds: string[];
  appointments: Array<{ personId: string; assignmentId: string }>;
};

async function closingPopulation(
  db: ClosingDb,
  period: ChecklistPeriod,
): Promise<ClosingPopulation> {
  const assignments = await db.employmentAssignment.findMany({
    where: {
      AND: [
        { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: period.periodEnd } }] },
        { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: period.periodStart } }] },
      ],
      terms: {
        some: {
          organizationUnitId: period.organizationUnitId ?? undefined,
          AND: [
            { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: period.periodEnd } }] },
            { OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.periodStart } }] },
          ],
        },
      },
    },
    select: { id: true, personId: true },
    orderBy: [{ personId: 'asc' }, { id: 'asc' }],
  });
  return {
    assignmentIds: assignments.map((assignment) => assignment.id),
    personIds: [...new Set(assignments.map((assignment) => assignment.personId))],
    appointments: assignments.map((assignment) => ({
      personId: assignment.personId,
      assignmentId: assignment.id,
    })),
  };
}

/** Appointments that record no time at all in the period, and people with only such ones. */
function exemptFromRecording(
  period: ChecklistPeriod,
  population: ClosingPopulation,
  termsOf: (assignmentId: string) => Array<{
    organizationUnitId: string;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    recordsTime: boolean;
  }>,
) {
  const assignmentIds = new Set<string>();
  const personIds = new Set(population.personIds);
  for (const { personId, assignmentId } of population.appointments) {
    const inPeriod = termsOf(assignmentId).filter(
      (term) =>
        (!period.organizationUnitId || term.organizationUnitId === period.organizationUnitId) &&
        (!term.effectiveFrom || term.effectiveFrom <= period.periodEnd) &&
        (!term.effectiveTo || term.effectiveTo > period.periodStart),
    );
    if (inPeriod.length && inPeriod.every((term) => term.recordsTime === false)) {
      assignmentIds.add(assignmentId);
    } else {
      personIds.delete(personId);
    }
  }
  return { assignmentIds, personIds };
}

async function closingBookingsAndAbsences(
  db: ClosingDb,
  period: ChecklistPeriod,
  population: ClosingPopulation,
) {
  if (population.personIds.length === 0) return { bookings: [], absences: [] };

  const [bookings, absences] = await Promise.all([
    db.booking.findMany({
      where: {
        personId: { in: population.personIds },
        startTime: { lte: new Date(period.periodEnd.getTime() + EDGE_MS) },
        OR: [
          { endTime: null },
          { endTime: { gte: new Date(period.periodStart.getTime() - EDGE_MS) } },
        ],
      },
      select: {
        id: true,
        personId: true,
        assignmentId: true,
        startTime: true,
        endTime: true,
        timeType: { select: { category: true } },
      },
      orderBy: [{ personId: 'asc' }, { startTime: 'asc' }],
    }),
    db.absence.findMany({
      where: {
        assignmentId: { in: population.assignmentIds },
        status: AbsenceStatus.APPROVED,
        startDate: { lte: period.periodEnd },
        endDate: { gte: period.periodStart },
      },
      select: {
        personId: true,
        assignmentId: true,
        type: true,
        startDate: true,
        endDate: true,
      },
      orderBy: [{ personId: 'asc' }, { assignmentId: 'asc' }, { startDate: 'asc' }],
    }),
  ]);
  return { bookings: bookings satisfies ClosingChecklistBooking[], absences };
}

async function openRequestCounts(
  db: ClosingDb,
  period: ChecklistPeriod,
  appointments: ClosingPopulation['appointments'],
  periodBookings: Array<{ id: string; startTime: Date }>,
  absentInUnit: (absence: { assignmentId: string; startDate: Date; endDate: Date }) => boolean,
) {
  const assignmentIds = appointments.map((appointment) => appointment.assignmentId);
  if (assignmentIds.length === 0) {
    return Promise.resolve({
      openCorrectionRequests: 0,
      openLeaveRequests: 0,
      openOvertimeRequests: 0,
      openCorrectionFindings: [] as ChecklistFinding[],
      openOvertimeFindings: [] as ChecklistFinding[],
    });
  }

  const [openWorkflows, requestedAbsences] = await Promise.all([
    db.workflowInstance.findMany({
      where: {
        type: { in: [WorkflowType.BOOKING_CORRECTION, WorkflowType.OVERTIME_APPROVAL] },
        status: {
          in: [WorkflowStatus.SUBMITTED, WorkflowStatus.PENDING, WorkflowStatus.ESCALATED],
        },
        assignmentId: { in: assignmentIds },
      },
      select: {
        id: true,
        type: true,
        assignmentId: true,
        entityType: true,
        entityId: true,
        requestPayload: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    db.absence.findMany({
      where: {
        assignmentId: { in: assignmentIds },
        status: AbsenceStatus.REQUESTED,
        startDate: { lte: period.periodEnd },
        endDate: { gte: period.periodStart },
      },
      select: { personId: true, assignmentId: true, startDate: true, endDate: true },
    }),
  ]);
  const openLeaveRequests = requestedAbsences.filter(absentInUnit).length;
  const openCorrectionWorkflows = openWorkflows.filter(
    (workflow) => workflow.type === WorkflowType.BOOKING_CORRECTION,
  );
  // A correction belongs to the period of the booking it corrects or of its requested new start.
  const edges = periodInstants(period);
  const inPeriod = (instant: Date) => instant >= edges.periodStart && instant <= edges.periodEnd;
  const periodBookingIds = new Set(
    openCorrectionWorkflows.length
      ? periodBookings.filter((booking) => inPeriod(booking.startTime)).map((booking) => booking.id)
      : [],
  );
  const openCorrections = openCorrectionWorkflows.filter((workflow) => {
    if (periodBookingIds.has(workflow.entityId)) return true;
    const payload = BookingRequestPayloadSchema.safeParse(workflow.requestPayload);
    return Boolean(
      payload.success && payload.data.startTime && inPeriod(new Date(payload.data.startTime)),
    );
  });
  // The appointment owner, not the requester: HR may file corrections on someone's behalf.
  const ownerByAssignment = new Map(
    appointments.map((appointment) => [appointment.assignmentId, appointment.personId]),
  );
  // Overtime belongs to the period that holds the end of the requested time, like its account.
  const openOvertimeFindings = openWorkflows.flatMap((workflow): ChecklistFinding[] => {
    if (workflow.type !== WorkflowType.OVERTIME_APPROVAL) return [];
    const payload = OvertimeApprovalPayloadSchema.safeParse(workflow.requestPayload);
    if (!payload.success || !inPeriod(overtimeInstant(payload.data.periodEnd))) return [];
    return [
      {
        reason: 'OPEN_OVERTIME',
        message: 'Overtime request is still open.',
        personId: payload.data.personId,
        workflowId: workflow.id,
      },
    ];
  });
  const openCorrectionFindings = openCorrections.map(
    (workflow): ChecklistFinding => ({
      reason: 'OPEN_CORRECTION',
      message: 'Booking correction request is still open.',
      personId: workflow.assignmentId ? ownerByAssignment.get(workflow.assignmentId) : undefined,
      workflowId: workflow.id,
      bookingId: workflow.entityType === 'Booking' ? workflow.entityId : undefined,
    }),
  );
  return {
    openCorrectionRequests: openCorrections.length,
    openLeaveRequests,
    openOvertimeRequests: openOvertimeFindings.length,
    openCorrectionFindings,
    openOvertimeFindings,
  };
}

/** Published shifts of the period against the bookings; drafts were never announced. */
async function rosterMismatchCount(
  db: ClosingDb,
  period: ChecklistPeriod,
  exemptPersonIds: Set<string>,
): Promise<number> {
  const edges = periodInstants(period);
  const rosters = await db.roster.findMany({
    where: {
      status: { not: RosterStatus.DRAFT },
      periodStart: { lte: period.periodEnd },
      periodEnd: { gte: period.periodStart },
      organizationUnitId: period.organizationUnitId ?? undefined,
    },
    include: {
      shifts: {
        where: { startTime: { gte: edges.periodStart, lte: edges.periodEnd } },
        include: { assignments: { select: { personId: true } } },
      },
    },
  });
  if (rosters.length === 0) return 0;

  const organizationUnitIds = [...new Set(rosters.map((roster) => roster.organizationUnitId))];
  const earliestRosterStart = new Date(
    Math.min(...rosters.map((roster) => roster.periodStart.getTime())),
  );
  const latestRosterEnd = new Date(
    Math.max(...rosters.map((roster) => rosterWindow(roster).to.getTime())),
  );

  const bookings = await db.booking.findMany({
    where: {
      assignment: {
        terms: {
          some: {
            organizationUnitId: { in: organizationUnitIds },
            AND: [
              { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: latestRosterEnd } }] },
              { OR: [{ effectiveTo: null }, { effectiveTo: { gt: earliestRosterStart } }] },
            ],
          },
        },
      },
      timeType: {
        category: { in: [...WORKING_TIME_CATEGORIES] },
      },
      startTime: { lt: latestRosterEnd },
      OR: [
        { endTime: { gt: earliestRosterStart } },
        { endTime: null, startTime: { gte: earliestRosterStart } },
      ],
    },
    select: {
      personId: true,
      assignmentId: true,
      startTime: true,
      endTime: true,
      timeType: { select: { category: true } },
    },
  });
  const terms = await termLookup(
    db,
    bookings.map((booking) => booking.assignmentId),
    earliestRosterStart,
    latestRosterEnd,
  );
  const bookingsByOrganizationUnit = new Map<string, PlanVsActualBooking[]>();
  for (const booking of bookings) {
    if (!booking.endTime) continue;
    const organizationUnitId = terms.at(
      booking.assignmentId,
      booking.startTime,
    )?.organizationUnitId;
    if (!organizationUnitId) continue;
    const organizationBookings = bookingsByOrganizationUnit.get(organizationUnitId) ?? [];
    organizationBookings.push(booking);
    bookingsByOrganizationUnit.set(organizationUnitId, organizationBookings);
  }
  const coverage = rosters.map((roster) =>
    buildRosterPlanVsActualFromBookings(
      withoutPeople(roster, exemptPersonIds),
      (bookingsByOrganizationUnit.get(roster.organizationUnitId) ?? []).filter((booking) =>
        overlapsRosterPeriod(booking, roster),
      ),
    ),
  );
  return coverage.reduce((sum, entry) => sum + entry.mismatchedSlots, 0);
}

function overlapsRosterPeriod(booking: PlanVsActualBooking, roster: RosterWithPlanShifts): boolean {
  return (
    booking.startTime < rosterWindow(roster).to &&
    (booking.endTime
      ? booking.endTime > roster.periodStart
      : booking.startTime >= roster.periodStart)
  );
}

/** People who record no time are neither expected on a shift nor counted towards its staffing. */
function withoutPeople(roster: RosterWithPlanShifts, personIds: Set<string>): RosterWithPlanShifts {
  return {
    ...roster,
    shifts: roster.shifts.map((shift) => {
      const assignments = shift.assignments.filter((entry) => !personIds.has(entry.personId));
      const removed = shift.assignments.length - assignments.length;
      return {
        ...shift,
        assignments,
        minStaffing: Math.max(shift.minStaffing - removed, 0),
      };
    }),
  };
}

async function balanceAnomalyCount(
  db: ClosingDb,
  period: ChecklistPeriod,
  assignmentIds: string[],
  inUnit: (assignmentId: string, at: Date) => boolean,
): Promise<number> {
  if (assignmentIds.length === 0) return 0;

  const threshold = closingBalanceAnomalyHours();
  const accounts = await db.timeAccount.findMany({
    where: {
      assignmentId: { in: assignmentIds },
      periodStart: { gte: period.periodStart },
      periodEnd: { lte: period.periodEnd },
      OR: [{ balance: { gt: threshold } }, { balance: { lt: -threshold } }],
    },
    select: { assignmentId: true, periodStart: true },
  });
  // An appointment that changed units has one account per unit.
  return accounts.filter((account) => inUnit(account.assignmentId, account.periodStart)).length;
}
