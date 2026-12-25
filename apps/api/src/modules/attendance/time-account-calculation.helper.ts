/** Deterministic account arithmetic from explicit appointment schedule snapshots. */
import { ConflictException } from '@nestjs/common';
import type { AbsenceType } from '@cueq/database';
import {
  absenceDayTarget,
  isKnownHoliday,
  roundToTwo,
  type HolidayCalendarDates,
} from '@cueq/domain';
import { requiredHolidays } from '../people/public.js';
import { addDays, berlinMidnight, isoWeekday } from './berlin-day.js';

type ScheduleTerm = {
  weeklyHours: { toNumber(): number } | number | null;
  dailyTargetHours: { toNumber(): number } | number | null;
  workingDays: number[];
  holidayCalendar: HolidayCalendarDates;
  policyReferences?: unknown;
  recordsTime?: boolean;
};

type CompletedBooking = { startTime: Date; endTime: Date | null };
/** An approved absence with inclusive date-only bounds stored at UTC midnight. */
type AbsenceDays = { type: AbsenceType; startDate: Date; endDate: Date };

function numberValue(value: { toNumber(): number } | number | null): number | null {
  return value === null ? null : typeof value === 'number' ? value : value.toNumber();
}

function scheduleHours(term: ScheduleTerm): {
  workingDays: number[];
  hoursPerWorkingDay: number;
} {
  const workingDays = [...new Set(term.workingDays)];
  const dailyTarget = numberValue(term.dailyTargetHours);
  const weeklyHours = numberValue(term.weeklyHours);
  if (
    workingDays.length === 0 ||
    workingDays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
    (dailyTarget === null && weeklyHours === null)
  ) {
    throw new ConflictException({
      code: 'TIME_ACCOUNT_SCHEDULE_REQUIRED',
      message:
        'Appointment schedule and holiday configuration must be explicit before preparing accounts.',
    });
  }
  const hoursPerWorkingDay = dailyTarget ?? (weeklyHours as number) / workingDays.length;
  if (!Number.isFinite(hoursPerWorkingDay) || hoursPerWorkingDay < 0) {
    throw new ConflictException({
      code: 'TIME_ACCOUNT_SCHEDULE_REQUIRED',
      message:
        'Appointment schedule and holiday configuration must be explicit before preparing accounts.',
    });
  }
  return {
    workingDays,
    hoursPerWorkingDay,
  };
}

function isUtcDayBoundary(value: Date): boolean {
  return (
    value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0
  );
}

function allowsUtcDayFraction(term: ScheduleTerm): boolean {
  return (
    typeof term.policyReferences === 'object' &&
    term.policyReferences !== null &&
    !Array.isArray(term.policyReferences) &&
    (term.policyReferences as Record<string, unknown>).timeAccountTargetProration ===
      'UTC_DAY_FRACTION'
  );
}

/** What is owed of a day's target: less under an approved absence, see absenceDayTarget. */
function dayTarget(
  target: number,
  date: string,
  absences: AbsenceDays[],
  bookings: CompletedBooking[],
): number {
  const worked = () =>
    actualHoursForInterval(bookings, berlinMidnight(date), berlinMidnight(addDays(date, 1)));
  return absences.reduce(
    (owed, absence) =>
      absence.startDate.toISOString().slice(0, 10) <= date &&
      date <= absence.endDate.toISOString().slice(0, 10)
        ? Math.min(owed, absenceDayTarget(absence.type, target, worked))
        : owed,
    target,
  );
}

/** Converts a stored inclusive period end (23:59:59 or a plain instant) to an exclusive bound. */
export function inclusivePeriodEndToExclusive(periodEnd: Date): Date {
  if (
    periodEnd.getUTCHours() === 23 &&
    periodEnd.getUTCMinutes() === 59 &&
    periodEnd.getUTCSeconds() === 59
  ) {
    return new Date(
      Date.UTC(periodEnd.getUTCFullYear(), periodEnd.getUTCMonth(), periodEnd.getUTCDate() + 1),
    );
  }
  return new Date(periodEnd.getTime() + 1);
}

/**
 * Target hours. Days of approved absence carry none, except time off in lieu; a day of sickness
 * owes what `bookings` (working time only) show was worked, at most its target.
 */
export function targetHoursForInterval(
  term: ScheduleTerm,
  from: Date,
  toExclusive: Date,
  absences: AbsenceDays[] = [],
  bookings: CompletedBooking[] = [],
): number {
  if ((!isUtcDayBoundary(from) || !isUtcDayBoundary(toExclusive)) && !allowsUtcDayFraction(term)) {
    throw new ConflictException({
      code: 'TIME_ACCOUNT_PARTIAL_DAY_POLICY_REQUIRED',
      message: 'Partial-day appointment boundaries require an explicit target-hours policy.',
    });
  }
  const { workingDays, hoursPerWorkingDay } = scheduleHours(term);
  const lastInstant = new Date(Math.max(from.getTime(), toExclusive.getTime() - 1));
  const holidays = new Set(
    requiredHolidays(
      term.holidayCalendar,
      from.toISOString().slice(0, 10),
      lastInstant.toISOString().slice(0, 10),
    ),
  );
  let target = 0;
  const day = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  while (day < toExclusive) {
    const nextDay = new Date(day.getTime() + 86_400_000);
    const isoWeekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay();
    const isoDate = day.toISOString().slice(0, 10);
    if (workingDays.includes(isoWeekday) && !holidays.has(isoDate)) {
      const coveredFrom = Math.max(from.getTime(), day.getTime());
      const coveredTo = Math.min(toExclusive.getTime(), nextDay.getTime());
      const owed = hoursPerWorkingDay * ((coveredTo - coveredFrom) / 86_400_000);
      target += dayTarget(owed, isoDate, absences, bookings);
    }
    day.setTime(nextDay.getTime());
  }
  return roundToTwo(target);
}

/**
 * Target hours of one calendar date, for display: an incomplete calendar or appointment without
 * hours must not stop clocking in, and whoever records no time owes no hours.
 */
export function targetHoursForDay(
  term: ScheduleTerm,
  date: string,
  absences: AbsenceDays[] = [],
  bookings: CompletedBooking[] = [],
): number {
  if (term.recordsTime === false) return 0;
  if (term.dailyTargetHours === null && term.weeklyHours === null) return 0;
  if (!term.workingDays.length) return 0;
  const { workingDays, hoursPerWorkingDay } = scheduleHours(term);
  return workingDays.includes(isoWeekday(date)) && !isKnownHoliday(term.holidayCalendar, date)
    ? roundToTwo(dayTarget(hoursPerWorkingDay, date, absences, bookings))
    : 0;
}

export function actualHoursForInterval(
  bookings: CompletedBooking[],
  from: Date,
  toExclusive: Date,
): number {
  const milliseconds = bookings.reduce((sum, booking) => {
    if (!booking.endTime) return sum;
    const start = Math.max(from.getTime(), booking.startTime.getTime());
    const end = Math.min(toExclusive.getTime(), booking.endTime.getTime());
    return sum + Math.max(0, end - start);
  }, 0);
  return roundToTwo(milliseconds / 3_600_000);
}
