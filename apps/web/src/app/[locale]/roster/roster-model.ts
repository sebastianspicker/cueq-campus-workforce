/** What the roster screen derives from the API answers, without any rendering. */
import type { OwnShift, PlanVsActualSlot, RosterDetail, RosterShiftDetail } from '@cueq/contracts';
import {
  addCalendarDays,
  berlinInstant,
  berlinToday,
  monthBounds,
} from '../../../shared/time/calendar-defaults';
import { localDateTimeInputToIsoInstant } from '../../../shared/time/datetime-local';
import {
  formatDayMonth,
  formatDayRange,
  formatTime,
  formatWeekday,
} from '../../../shared/time/format';

export type TranslationFn = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};

const MAX_ROSTER_DAYS = 93;

/** Writes answer with records the screen reloads anyway. */
export const anyAnswer = { parse: () => true as const };

function isPlanner(role: string | null): boolean {
  return role === 'SHIFT_PLANNER' || role === 'HR' || role === 'ADMIN';
}

export function seesPlans(role: string | null): boolean {
  return role === 'TEAM_LEAD' || isPlanner(role);
}

export function isHrRole(role: string | null): boolean {
  return role === 'HR' || role === 'ADMIN';
}

/** Planners change their own unit only; HR every unit. */
export function canWrite(role: string | null, ownUnit: string, rosterUnit: string): boolean {
  return isHrRole(role) || (role === 'SHIFT_PLANNER' && ownUnit === rosterUnit);
}

export const dayOf = (instant: string) => berlinToday(new Date(instant));

/**
 * First and last day that count. Period ends are exclusive midnights, in Berlin or in UTC, or the
 * last second of a day, so a few hours back always lands on the last day.
 */
export function periodDays(period: { periodStart: string; periodEnd: string }) {
  const last = new Date(Date.parse(period.periodEnd) - 3 * 3_600_000);
  return { first: dayOf(period.periodStart), last: berlinToday(last) };
}

export function periodText(
  period: { periodStart: string; periodEnd: string },
  locale: string,
): string {
  const { first, last } = periodDays(period);
  return formatDayRange(first, last, locale);
}

/**
 * Finds the rosters of a month whether their period was stored at Berlin or at UTC midnights: the
 * later of the two starts and the earlier of the two ends, so that no neighbour is found as well.
 */
export function monthRange(month: string) {
  const { first, last } = monthBounds(month);
  return {
    from: `${first}T00:00:00.000Z`,
    to: berlinInstant(addCalendarDays(last, 1), '00:00'),
  };
}

type PeriodProblem = 'order' | 'tooLong' | null;

/** The instants to store for a first and a last day that both count. */
export function newPeriod(first: string, last: string) {
  const days = (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1;
  const problem: PeriodProblem = days < 1 ? 'order' : days > MAX_ROSTER_DAYS ? 'tooLong' : null;
  const periodStart = localDateTimeInputToIsoInstant(`${first}T00:00`) ?? '';
  let periodEnd = localDateTimeInputToIsoInstant(`${addCalendarDays(last, 1)}T00:00`) ?? '';
  // The API counts 93 times 24 hours; the night the clocks go back is one hour longer.
  const limit = Date.parse(periodStart) + MAX_ROSTER_DAYS * 86_400_000;
  if (!problem && Date.parse(periodEnd) > limit) periodEnd = new Date(limit).toISOString();
  return { problem, periodStart, periodEnd };
}

export function shiftName(t: TranslationFn, shiftType: string): string {
  return t.has(`shiftType.${shiftType}`) ? t(`shiftType.${shiftType}`) : shiftType;
}

export function dayTitle(day: string, locale: string): string {
  return `${formatWeekday(day, locale)}, ${formatDayMonth(day, locale)}`;
}

export function timeSpan(shift: { startTime: string; endTime: string }, locale: string): string {
  return `${formatTime(shift.startTime, locale)}–${formatTime(shift.endTime, locale)}`;
}

export function shiftLabel(
  t: TranslationFn,
  shift: { startTime: string; endTime: string; shiftType: string },
  locale: string,
): string {
  const day = dayTitle(dayOf(shift.startTime), locale);
  return `${shiftName(t, shift.shiftType)}, ${day}, ${timeSpan(shift, locale)}`;
}

export function byDay<T extends Pick<OwnShift, 'startTime'>>(shifts: T[]) {
  const days = new Map<string, T[]>();
  for (const shift of [...shifts].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
    const day = dayOf(shift.startTime);
    days.set(day, [...(days.get(day) ?? []), shift]);
  }
  return [...days].map(([day, items]) => ({ day, items }));
}

export const fullName = (person: { firstName: string; lastName: string }) =>
  `${person.lastName}, ${person.firstName}`;

/** Every day of the period, plus days on which a shift of it starts. */
export function rosterDays(roster: RosterDetail): string[] {
  const { first, last } = periodDays(roster);
  const days = new Set<string>();
  for (let day = first; day <= last; day = addCalendarDays(day, 1)) days.add(day);
  for (const shift of roster.shifts) days.add(dayOf(shift.startTime));
  return [...days].sort();
}

/** One row per person who has a shift, and the names of those who have none. */
export function peopleRows(roster: RosterDetail) {
  const people = new Map<string, string>();
  for (const shift of roster.shifts)
    for (const entry of shift.assignments) people.set(entry.personId, fullName(entry));
  return {
    rows: [...people]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de')),
    without: roster.members
      .filter((member) => !people.has(member.id))
      .map(fullName)
      .sort((a, b) => a.localeCompare(b, 'de')),
  };
}

export const understaffed = (shifts: RosterShiftDetail[]) =>
  shifts.filter((shift) => shift.assignments.length < shift.minStaffing);

export type Conflict = { kind: string; id: string };
export type ShiftProblem = { name: string; kind: string };

/** The publish check names assignments; each belongs at its shift. */
export function problemsByShift(shifts: RosterShiftDetail[], conflicts: Conflict[]) {
  const problems = new Map<string, ShiftProblem[]>();
  for (const shift of shifts) {
    const found = shift.assignments.flatMap((entry) =>
      conflicts
        .filter((conflict) => conflict.id === entry.id)
        .map(({ kind }) => ({ name: fullName(entry), kind })),
    );
    if (found.length) problems.set(shift.id, found);
  }
  return problems;
}

/** The entries still in the way; removing an assignment takes its problem with it. */
export const problemCount = (problems: Map<string, ShiftProblem[]>) =>
  [...problems.values()].reduce((sum, entries) => sum + entries.length, 0);

/** A shift that is still to come proves nothing, so only finished ones are compared. */
export function deviations(slots: PlanVsActualSlot[], now: number) {
  const ended = slots.filter((slot) => Date.parse(slot.endTime) <= now);
  return {
    ended: ended.length,
    gaps: ended.filter((slot) => slot.actualHeadcount < slot.plannedHeadcount),
    over: ended.filter((slot) => slot.actualHeadcount > slot.plannedHeadcount),
  };
}

/** Only what differs from the stored shift is sent. */
export function shiftChanges(
  shift: RosterShiftDetail,
  next: { startTime: string; endTime: string; shiftType: string; minStaffing: number },
) {
  const same = {
    startTime: Date.parse(shift.startTime) === Date.parse(next.startTime),
    endTime: Date.parse(shift.endTime) === Date.parse(next.endTime),
    shiftType: shift.shiftType === next.shiftType,
    minStaffing: shift.minStaffing === next.minStaffing,
  };
  return Object.fromEntries(
    Object.entries(next).filter(([key]) => !same[key as keyof typeof same]),
  );
}
