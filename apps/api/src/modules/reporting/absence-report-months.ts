/** Splits absences into calendar months and decides which totals and types may be shown. */
import { countAssignmentWorkingDays } from '@cueq/domain';
import {
  identifiesFewPeople,
  rangeIsSuppressed,
} from '../../application/reporting/monthly-privacy.js';
import { requiredHolidays } from '../people/public.js';
import { databaseNumber } from './reporting-analytics-aggregation.helper.js';

export type TermAbsence = {
  personId: string;
  type: string;
  startDate: Date;
  endDate: Date;
  days: unknown;
  workingDays: number[];
  holidayDates: string[];
  region: string | null;
};

export type UnitMember = {
  personId: string;
  employmentStartDate: Date | null;
  employmentEndDate: Date | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

type CalendarMonth = { first: string; last: string };
type TypeGroup = { people: Set<string>; requests: number; days: number };
type MonthGroups = Map<string, TypeGroup>;

/** Every month of a range that starts on the first and ends on the last day of a month. */
export function calendarMonths(from: string, to: string): CalendarMonth[] {
  const months: CalendarMonth[] = [];
  for (let first = from; first <= to; ) {
    const next = new Date(`${first}T00:00:00.000Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    months.push({
      first,
      last: new Date(next.getTime() - 86_400_000).toISOString().slice(0, 10),
    });
    first = next.toISOString().slice(0, 10);
  }
  return months;
}

export function peopleInMonth(members: UnitMember[], { first, last }: CalendarMonth) {
  const from = new Date(`${first}T00:00:00.000Z`);
  const to = new Date(`${last}T23:59:59.000Z`);
  return new Set(
    members
      .filter(
        (member) =>
          (!member.employmentStartDate || member.employmentStartDate <= to) &&
          (!member.employmentEndDate || member.employmentEndDate >= from) &&
          (!member.effectiveFrom || member.effectiveFrom <= to) &&
          (!member.effectiveTo || member.effectiveTo > from),
      )
      .map((member) => member.personId),
  );
}

/**
 * Only working days inside the month count; fully contained absences keep their stored days.
 * An absence that spans months counts in each of them: counting it once per range would make the
 * months add up to more than the range, and that difference can be one person's absence.
 */
function groupMonth(absences: TermAbsence[], { first, last }: CalendarMonth): MonthGroups {
  const groups: MonthGroups = new Map();
  for (const absence of absences) {
    const start = absence.startDate.toISOString().slice(0, 10);
    const end = absence.endDate.toISOString().slice(0, 10);
    if (start > last || end < first) continue;
    const startDate = start > first ? start : first;
    const endDate = end < last ? end : last;
    const days =
      start >= first && end <= last
        ? databaseNumber(absence.days)
        : countAssignmentWorkingDays({
            startDate,
            endDate,
            workingDays: absence.workingDays,
            holidayDates: requiredHolidays(absence, startDate, endDate),
          });
    if (days <= 0) continue;
    const group = groups.get(absence.type) ?? { people: new Set(), requests: 0, days: 0 };
    group.people.add(absence.personId);
    group.requests += 1;
    group.days += days;
    groups.set(absence.type, group);
  }
  return groups;
}

function contributors(groups: MonthGroups, types: Iterable<string>, readerId: string) {
  const people = new Set([...types].flatMap((type) => [...(groups.get(type)?.people ?? [])]));
  return { everyone: people.size, others: people.size - (people.has(readerId) ? 1 : 0) };
}

/**
 * Total minus shown types equals the hidden rest, so the rest must be a large enough group itself.
 * The smallest types that could be shown join it until it is; a single rare type never stays alone.
 */
function hiddenTypes(groups: MonthGroups, readerId: string, minGroupSize: number): string[] {
  const count = (types: string[]) => contributors(groups, types, readerId);
  const ascending = [...groups.keys()].sort(
    (left, right) => count([left]).others - count([right]).others || left.localeCompare(right),
  );
  const hidden: string[] = [];
  for (const type of ascending) {
    const restIsSafe = !identifiesFewPeople(count(hidden), minGroupSize);
    if (restIsSafe && !identifiesFewPeople(count([type]), minGroupSize)) break;
    hidden.push(type);
  }
  return hidden;
}

function sum(groups: TypeGroup[]) {
  return {
    requests: groups.reduce((total, group) => total + group.requests, 0),
    days: Number(groups.reduce((total, group) => total + group.days, 0).toFixed(2)),
  };
}

/** Null when a month of the range could identify someone. */
export function summarizeAbsences(
  absences: TermAbsence[],
  months: CalendarMonth[],
  readerId: string,
  minGroupSize: number,
) {
  const monthly = months.map((month) => groupMonth(absences, month));
  const monthlyContributors = monthly.map((groups) =>
    contributors(groups, groups.keys(), readerId),
  );
  if (rangeIsSuppressed(monthlyContributors, minGroupSize)) return null;

  // A type is shown only if every single month of the range shows it or merges nothing. The range
  // then says no more than its months do.
  const mergingMonths = monthly
    .map((groups) => ({ groups, hidden: hiddenTypes(groups, readerId, minGroupSize) }))
    .filter(({ hidden }) => hidden.length > 0);
  const isShown = (type: string) =>
    mergingMonths.every(({ groups, hidden }) => groups.has(type) && !hidden.includes(type));

  const buckets = new Map<string, TypeGroup[]>();
  for (const [type, group] of monthly.flatMap((groups) => [...groups])) {
    const bucket = isShown(type) ? type : 'OTHER';
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), group]);
  }
  return {
    totals: sum([...buckets.values()].flat()),
    buckets: [...buckets]
      .map(([type, groups]) => ({ type, ...sum(groups) }))
      .sort(
        (left, right) =>
          Number(left.type === 'OTHER') - Number(right.type === 'OTHER') ||
          left.type.localeCompare(right.type),
      ),
  };
}
