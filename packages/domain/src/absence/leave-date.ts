/** Normalizes leave-policy dates and builds year-bounded usage entries. */
import { parseDateOrDateTime } from '../calendar/date-parsing.js';
import type { LeaveUsageEntry } from './leave-ledger.types.js';

/** Split a policy `MM-DD` value; LeaveRuleSchema guarantees the format of stored rules. */
function parseMonthDay(value: string): { month: number; day: number } {
  const match = /^(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid month-day value: ${value}`);
  return { month: Number(match[1]), day: Number(match[2]) };
}

/** Return the inclusive UTC start boundary for a leave-ledger year. */
function startOfYear(year: number): Date {
  return new Date(Date.UTC(year, 0, 1));
}

/** Return the inclusive UTC end boundary for a leave-ledger year. */
function endOfYear(year: number): Date {
  return new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));
}

/** Resolve a recurring policy deadline at the final millisecond of that UTC day. */
export function deadlineForYear(year: number, monthDay: string): Date {
  const { month, day } = parseMonthDay(monthDay);
  return new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
}

/**
 * Count the full months of employment within the ledger year (TV-L §26(2)). A month runs from the
 * first day of employment to the day before the same date of the next month (BGB §§187, 188).
 */
export function fullMonthsOfEmployment(
  year: number,
  employmentStartDate?: string,
  employmentEndDate?: string,
): number {
  const yearStart = startOfYear(year);
  const yearEnd = endOfYear(year);
  const start = employmentStartDate ? parseDateOrDateTime(employmentStartDate) : yearStart;
  const end = employmentEndDate ? parseDateOrDateTime(employmentEndDate) : yearEnd;
  const from = start > yearStart ? start : yearStart;
  const to = end < yearEnd ? end : yearEnd;
  const dayAfterEnd = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate() + 1);

  let months = 0;
  while (months < 12) {
    const month = from.getUTCMonth() + months + 1;
    let next = Date.UTC(from.getUTCFullYear(), month, from.getUTCDate());
    // Without a matching day the month ends with the last day of the next month.
    if (new Date(next).getUTCDate() !== from.getUTCDate()) {
      next = Date.UTC(from.getUTCFullYear(), month + 1, 1);
    }
    if (next > dayAfterEnd) break;
    months += 1;
  }
  return months;
}

/** Whether the appointment has at least one day in the ledger year. */
export function employmentOverlapsYear(
  year: number,
  employmentStartDate?: string,
  employmentEndDate?: string,
): boolean {
  const start = employmentStartDate ? parseDateOrDateTime(employmentStartDate) : startOfYear(year);
  const end = employmentEndDate ? parseDateOrDateTime(employmentEndDate) : endOfYear(year);
  return start <= endOfYear(year) && end >= startOfYear(year) && start <= end;
}

/** Select and chronologically order the usage of the ledger year. */
export function usageEntriesForLedger(
  entries: LeaveUsageEntry[] | undefined,
  year: number,
): LeaveUsageEntry[] {
  const yearStart = startOfYear(year);
  const yearEnd = endOfYear(year);
  return (entries ?? [])
    .filter((entry) => {
      const when = parseDateOrDateTime(entry.date);
      return when >= yearStart && when <= yearEnd;
    })
    .sort((left, right) => left.date.localeCompare(right.date));
}
