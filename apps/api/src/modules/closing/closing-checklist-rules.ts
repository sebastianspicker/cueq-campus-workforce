/** Evaluates pure booking-derived metrics for the closing checklist. */
import { setImmediate } from 'node:timers/promises';
import { TimeTypeCategory, type AbsenceType } from '@cueq/database';
import { MAX_BOOKING_DURATION_MS } from '@cueq/contracts';
import {
  allowsWorkDuringAbsence,
  evaluateTimeRules,
  groupWorkPeriods,
  isWorkingTimeCategory,
  mergeWorkIntervals,
  type ChecklistFinding,
} from '@cueq/domain';
import { getWorkingTimeRules, type PolicyCatalogRule, type WorkingTimeRules } from '@cueq/policy';
import { periodInstants } from '../../application/time/month-boundaries.js';
import { berlinDate, berlinMidnight } from '../attendance/public.js';
import { closingBookingGapMinutes } from './closing-config.js';

/** Maximum findings attached to one checklist item; counts and the findings route stay uncapped. */
export const MAX_CHECKLIST_FINDINGS = 20;

const DAY_MS = 86_400_000;

/** Other requests get a turn after this many people. */
const PEOPLE_PER_TURN = 100;

const HOUR_MS = 3_600_000;
const datesByHour = new Map<number, string>();

/** `berlinDate` for hundreds of thousands of bookings: the date holds for a whole UTC hour. */
function dayOf(instant: Date): string {
  const hour = Math.floor(instant.getTime() / HOUR_MS);
  let date = datesByHour.get(hour);
  if (date === undefined) {
    date = berlinDate(instant);
    if (datesByHour.size >= 20_000) datesByHour.clear();
    datesByHour.set(hour, date);
  }
  return date;
}

type RuleIntervalType = 'WORK' | 'DEPLOYMENT' | 'PAUSE';

export type ClosingChecklistBooking = {
  id: string;
  personId: string;
  assignmentId: string;
  startTime: Date;
  endTime: Date | null;
  timeType: { category: TimeTypeCategory };
};

export type ClosingTimeThresholds = {
  dailyMaxMinutes: number;
  minRestMinutes: number;
};

type RuleBooking = {
  startTime: Date;
  endTime: Date;
  type: RuleIntervalType;
  /** Whether the booking belongs to the unit of the closing period. */
  inUnit: boolean;
};

/** What closing needs to know about the terms behind the bookings. */
type ClosingBookingScope = {
  inUnit: (booking: ClosingChecklistBooking) => boolean;
  recordsTime: (booking: ClosingChecklistBooking) => boolean;
};

export type ClosingBookingInput = ClosingBookingScope & {
  periodId: string;
  periodStart: Date;
  periodEnd: Date;
  thresholds: ClosingTimeThresholds;
  /** Also those of the days before and after the period, which only decide what lies inside it. */
  bookings: ClosingChecklistBooking[];
  appointments: Array<{ personId: string; assignmentId: string }>;
  absences: Array<{ assignmentId: string; type: AbsenceType; startDate: Date; endDate: Date }>;
  /** Appointments with a planned target in the period, and the days on which work is planned. */
  plan: { expectsBookings: Set<string>; expectedDays: Map<string, string[]> };
  /** Berlin date of today: later days cannot be missing yet. */
  today: string;
  policyHistory?: ReadonlyArray<PolicyCatalogRule>;
};

/** How the rules see a booking; null when it is neither work nor a break. */
function ruleIntervalType(category: TimeTypeCategory): RuleIntervalType | null {
  if (category === TimeTypeCategory.PAUSE) return 'PAUSE';
  if (category === TimeTypeCategory.DEPLOYMENT) return 'DEPLOYMENT';
  return isWorkingTimeCategory(category) ? 'WORK' : null;
}

function ruleBookingsByPerson(input: ClosingBookingInput): Map<string, RuleBooking[]> {
  const { periodStart, periodEnd } = periodInstants(input);
  const byPerson = new Map<string, RuleBooking[]>();
  for (const booking of input.bookings) {
    const type = ruleIntervalType(booking.timeType.category);
    if (!booking.endTime || !type || !input.recordsTime(booking)) continue;
    const entries = byPerson.get(booking.personId) ?? [];
    const isOversized =
      booking.endTime.getTime() - booking.startTime.getTime() > MAX_BOOKING_DURATION_MS;
    const startTime = isOversized
      ? new Date(Math.max(booking.startTime.getTime(), periodStart.getTime()))
      : booking.startTime;
    const endTime = isOversized
      ? new Date(Math.min(booking.endTime.getTime(), periodEnd.getTime()))
      : booking.endTime;
    if (startTime >= endTime) continue;
    entries.push({ startTime, endTime, type, inUnit: input.inUnit(booking) });
    byPerson.set(booking.personId, entries);
  }
  return byPerson;
}

/** The calendar dates of the period; its bounds are stored in UTC. */
function periodDays(input: { periodStart: Date; periodEnd: Date }) {
  const first = input.periodStart.toISOString().slice(0, 10);
  const last = input.periodEnd.toISOString().slice(0, 10);
  return (day: string) => day >= first && day <= last;
}

type ClosingRules = Omit<WorkingTimeRules, 'surchargeRule'>;

/** The rules at the start of the period, with the limits HR has set for it. */
function closingRules(
  periodStart: Date,
  thresholds: ClosingTimeThresholds,
  history?: ReadonlyArray<PolicyCatalogRule>,
): ClosingRules {
  const { breakRule, restRule, maxHoursRule } = getWorkingTimeRules(dayOf(periodStart), history);
  return {
    breakRule,
    restRule: { ...restRule, minRestHours: thresholds.minRestMinutes / 60 },
    maxHoursRule: { ...maxHoursRule, maxDailyHoursExtended: thresholds.dailyMaxMinutes / 60 },
  };
}

/** Counts long gaps inside one work period; the rest between two shifts is not a gap. */
function bookingGapCount(
  bookingsByPerson: Map<string, RuleBooking[]>,
  rules: ClosingRules,
  inPeriod: (day: string) => boolean,
) {
  const maxGapMs = closingBookingGapMinutes() * 60_000;
  let gaps = 0;
  for (const entries of bookingsByPerson.values()) {
    const longGaps = entries.flatMap((current, index) => {
      const previous = entries[index - 1];
      const startMs = current.startTime.getTime();
      if (!previous || startMs - previous.endTime.getTime() <= maxGapMs) return [];
      if (!(previous.inUnit || current.inUnit) || !inPeriod(dayOf(current.startTime))) return [];
      return [{ previousEndMs: previous.endTime.getTime(), startMs }];
    });
    if (longGaps.length === 0) continue;
    const { periods } = groupWorkPeriods(
      mergeWorkIntervals(
        entries
          .filter((entry) => entry.type !== 'PAUSE')
          .map((entry) => ({
            startMs: entry.startTime.getTime(),
            endMs: entry.endTime.getTime(),
          })),
      ),
      {
        minRestMs: rules.restRule.minRestHours * 3_600_000,
        minBreakMs: rules.breakRule.minSegmentMinutes * 60_000,
      },
    );
    gaps += longGaps.filter((gap) =>
      periods.some((period) => period.startMs < gap.startMs && gap.startMs < period.endMs),
    ).length;
  }
  return gaps;
}

/** Surcharges are left out: closing does not use them. */
function policyOutcome(entries: RuleBooking[], periodId: string, rules: ClosingRules) {
  return evaluateTimeRules(
    {
      week: `closing-${periodId}`,
      targetHours: 0,
      timezone: 'Europe/Berlin',
      intervals: entries.map((entry) => ({
        start: entry.startTime.toISOString(),
        end: entry.endTime.toISOString(),
        type: entry.type,
      })),
    },
    rules,
  );
}

/**
 * Where an outcome of the rules lies. `date` decides which month reports it: the day a work period
 * starts, the later start of a rest, or the Thursday of a week (most of its days are in that month).
 */
function outcomeLocation(context: Record<string, unknown> = {}) {
  const text = (key: string) => {
    const value = context[key];
    return typeof value === 'string' ? value : undefined;
  };
  // A week is named "from <Monday>".
  const weekStart = text('week')?.slice('from '.length);
  if (weekStart) {
    const start = berlinMidnight(weekStart);
    const end = new Date(start.getTime() + 7 * DAY_MS - 1);
    const thursday = new Date(Date.parse(weekStart) + 3 * DAY_MS).toISOString().slice(0, 10);
    return { date: thursday, day: weekStart, window: [start, end] as const };
  }
  const from = text('previousEnd') ?? text('currentStart') ?? text('from') ?? text('start');
  const to = text('nextStart') ?? text('nextEnd') ?? text('to') ?? text('end');
  if (!from || !to) return { date: undefined, day: undefined, window: undefined };
  const later = text('nextStart');
  const date = text('day') ?? dayOf(new Date(later ?? from));
  return { date, day: date, from, to, window: [new Date(from), new Date(to)] as const };
}

/** The finding for one outcome, or null when it is not this month's or not this unit's business. */
function outcomeFinding(
  outcome: { code: string; message: string; context?: Record<string, unknown> },
  personId: string,
  entries: RuleBooking[],
  inPeriod: (day: string) => boolean,
): ChecklistFinding | null {
  const { date, day, from, to, window } = outcomeLocation(outcome.context);
  if (date && !inPeriod(date)) return null;
  const behind = entries.filter(
    (entry) =>
      entry.type !== 'PAUSE' &&
      (!window || (entry.startTime <= window[1] && entry.endTime >= window[0])),
  );
  if (!behind.some((entry) => entry.inUnit)) return null;
  // Times and totals of another unit are none of this unit's business.
  if (behind.some((entry) => !entry.inUnit)) {
    return {
      reason: outcome.code,
      message: 'This rule is broken together with working time in another organization unit.',
      personId,
      day,
    };
  }
  return { reason: outcome.code, message: outcome.message, personId, day, from, to };
}

/** Open and oversized bookings of this unit, split by whether this month has to repair them. */
function bookingRecordFindings(input: ClosingBookingInput, inPeriod: (day: string) => boolean) {
  const { periodStart, periodEnd } = periodInstants(input);
  const errors: ChecklistFinding[] = [];
  const earlierOpen: ChecklistFinding[] = [];
  for (const booking of input.bookings) {
    const isOversized =
      booking.endTime !== null &&
      booking.endTime.getTime() - booking.startTime.getTime() > MAX_BOOKING_DURATION_MS;
    // Looking up the term costs more than this test, and almost every booking is fine.
    if (booking.endTime !== null && !isOversized) continue;
    if (!input.inUnit(booking) || !input.recordsTime(booking)) continue;
    const record = {
      personId: booking.personId,
      assignmentId: booking.assignmentId,
      bookingId: booking.id,
      from: booking.startTime.toISOString(),
    };
    if (booking.endTime === null) {
      const day = dayOf(booking.startTime);
      if (inPeriod(day)) {
        errors.push({
          reason: 'OPEN_BOOKING',
          message: 'Booking has no end time.',
          ...record,
          day,
        });
      } else if (booking.startTime < periodStart) {
        earlierOpen.push({
          reason: 'OPEN_BOOKING_BEFORE_PERIOD',
          message: 'A booking from before this period has no end time.',
          ...record,
          day,
        });
      }
    } else if (booking.startTime <= periodEnd && booking.endTime >= periodStart) {
      errors.push({
        reason: 'OVERSIZED_BOOKING',
        message: 'Booking exceeds the maximum allowed duration.',
        ...record,
        to: booking.endTime.toISOString(),
      });
    }
  }
  return { errors, earlierOpen };
}

async function ruleOutcomeFindings(
  bookingsByPerson: Map<string, RuleBooking[]>,
  periodId: string,
  rules: ClosingRules,
  inPeriod: (day: string) => boolean,
): Promise<{ violations: ChecklistFinding[]; warnings: ChecklistFinding[] }> {
  const violations: ChecklistFinding[] = [];
  const warnings: ChecklistFinding[] = [];
  let evaluated = 0;
  for (const [personId, entries] of bookingsByPerson) {
    evaluated += 1;
    if (evaluated % PEOPLE_PER_TURN === 0) await setImmediate();
    const outcome = policyOutcome(entries, periodId, rules);
    for (const violation of outcome.violations) {
      const finding = outcomeFinding(violation, personId, entries, inPeriod);
      if (finding) violations.push(finding);
    }
    for (const warning of outcome.warnings) {
      // A single day above 8 h is normal; the weekly limit and the average show who needs time off.
      if (warning.code === 'MAX_DAILY_HOURS_EXTENDED_RANGE') continue;
      const finding = outcomeFinding(warning, personId, entries, inPeriod);
      if (finding) warnings.push(finding);
    }
  }
  return { violations, warnings };
}

/** Which appointments the period has anything from, and the days that are accounted for. */
function coverageOf(input: ClosingBookingInput) {
  const { periodStart, periodEnd } = periodInstants(input);
  const bookedDays = new Map<string, Set<string>>();
  const covered = new Set<string>();
  for (const booking of input.bookings) {
    if (!isWorkingTimeCategory(booking.timeType.category)) continue;
    const days = bookedDays.get(booking.assignmentId) ?? new Set<string>();
    days.add(dayOf(booking.startTime));
    bookedDays.set(booking.assignmentId, days);
    if (
      booking.endTime &&
      booking.startTime <= periodEnd &&
      booking.endTime >= periodStart &&
      input.inUnit(booking)
    ) {
      covered.add(booking.assignmentId);
    }
  }
  const absences = new Map<string, Array<{ from: string; to: string }>>();
  for (const absence of input.absences) {
    covered.add(absence.assignmentId);
    const list = absences.get(absence.assignmentId) ?? [];
    list.push({
      from: absence.startDate.toISOString().slice(0, 10),
      to: absence.endDate.toISOString().slice(0, 10),
    });
    absences.set(absence.assignmentId, list);
  }
  const accountedFor = (assignmentId: string, day: string) =>
    bookedDays.get(assignmentId)?.has(day) ||
    absences.get(assignmentId)?.some(({ from, to }) => from <= day && day <= to);
  return { covered, accountedFor };
}

/** Appointments without any coverage, and single planned days without booking or absence. */
function coverageFindings(input: ClosingBookingInput) {
  const { covered, accountedFor } = coverageOf(input);
  const missing: ChecklistFinding[] = [];
  const uncovered: ChecklistFinding[] = [];
  for (const { personId, assignmentId } of input.appointments) {
    if (!covered.has(assignmentId) && input.plan.expectsBookings.has(assignmentId)) {
      missing.push({
        reason: 'NO_BOOKING_OR_ABSENCE',
        message: 'Appointment has no booking and no approved absence in the period.',
        personId,
        assignmentId,
      });
      continue;
    }
    for (const day of input.plan.expectedDays.get(assignmentId) ?? []) {
      if (day >= input.today || accountedFor(assignmentId, day)) continue;
      uncovered.push({
        reason: 'NO_BOOKING_OR_ABSENCE_ON_DAY',
        message: 'A planned working day has no booking and no approved absence.',
        personId,
        assignmentId,
        day,
      });
    }
  }
  return { missing, uncovered };
}

/** Work on a day of approved leave: booked before the leave was, or before booking refused it. */
function leaveDayFindings(input: ClosingBookingInput, inPeriod: (day: string) => boolean) {
  const leave = new Map<string, ClosingBookingInput['absences']>();
  for (const absence of input.absences) {
    if (allowsWorkDuringAbsence(absence.type)) continue;
    leave.set(absence.assignmentId, [...(leave.get(absence.assignmentId) ?? []), absence]);
  }
  return input.bookings.flatMap((booking): ChecklistFinding[] => {
    const days = leave.get(booking.assignmentId);
    if (!days || !isWorkingTimeCategory(booking.timeType.category)) return [];
    const day = dayOf(booking.startTime);
    const isLeave = days.some(
      ({ startDate, endDate }) =>
        startDate.toISOString().slice(0, 10) <= day && day <= endDate.toISOString().slice(0, 10),
    );
    if (!isLeave || !inPeriod(day) || !input.inUnit(booking)) return [];
    return [
      {
        reason: 'WORK_DURING_LEAVE',
        message: 'Work is booked on a day of approved absence.',
        personId: booking.personId,
        assignmentId: booking.assignmentId,
        bookingId: booking.id,
        day,
      },
    ];
  });
}

export async function calculateClosingBookingMetrics(input: ClosingBookingInput) {
  const rules = closingRules(input.periodStart, input.thresholds, input.policyHistory);
  const inPeriod = periodDays(input);
  const bookingsByPerson = ruleBookingsByPerson(input);
  const { violations, warnings } = await ruleOutcomeFindings(
    bookingsByPerson,
    input.periodId,
    rules,
    inPeriod,
  );
  const records = bookingRecordFindings(input, inPeriod);
  const ruleFindings = [...records.errors, ...violations];
  const { missing, uncovered } = coverageFindings(input);
  const leaveDays = leaveDayFindings(input, inPeriod);
  return {
    missingBookings: missing.length,
    uncoveredDays: uncovered.length,
    bookingGaps: bookingGapCount(bookingsByPerson, rules, inPeriod),
    ruleViolations: ruleFindings.length,
    earlierOpenBookings: records.earlierOpen.length,
    leaveDaysWorked: leaveDays.length,
    workingTimeWarnings: warnings.length,
    findings: {
      MISSING_BOOKINGS: missing,
      UNCOVERED_DAYS: uncovered,
      RULE_VIOLATIONS: ruleFindings,
      OPEN_BOOKINGS_BEFORE_PERIOD: records.earlierOpen,
      WORK_DURING_LEAVE: leaveDays,
      WORKING_TIME_WARNINGS: warnings,
    },
  };
}
