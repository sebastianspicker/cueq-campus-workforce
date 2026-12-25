/** Public holidays of an appointment: stored dates first, computed for years nobody entered. */
import { parseDateOnly } from '../calendar/date-parsing.js';

export interface HolidayCalendarDates {
  holidayDates: string[];
  /** ISO 3166-2 code of the state whose statutory holidays fill years without stored dates. */
  region?: string | null;
}

export class HolidayCalendarIncompleteError extends RangeError {
  constructor(readonly year: number) {
    super(`The holiday calendar has no dates for ${year}.`);
    this.name = 'HolidayCalendarIncompleteError';
  }
}

const DAY_MS = 86_400_000;

function shifted(date: Date, days: number): string {
  return new Date(date.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Gregorian Easter Sunday (Meeus, Jones and Butcher). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1));
}

/** Statutory holidays of North Rhine-Westphalia. */
function northRhineWestphalia(year: number): string[] {
  const easter = easterSunday(year);
  return [
    `${year}-01-01`,
    shifted(easter, -2), // Good Friday
    shifted(easter, 1), // Easter Monday
    `${year}-05-01`,
    shifted(easter, 39), // Ascension Day
    shifted(easter, 50), // Whit Monday
    shifted(easter, 60), // Corpus Christi
    `${year}-10-03`,
    `${year}-11-01`,
    `${year}-12-25`,
    `${year}-12-26`,
  ].sort();
}

function yearDates(calendar: HolidayCalendarDates, year: number): string[] | null {
  const stored = calendar.holidayDates.filter((date) => date.startsWith(`${year}-`));
  if (stored.length > 0) return stored;
  if (calendar.region === 'DE-NW') return northRhineWestphalia(year);
  // A calendar without any date was entered as "no holidays"; one that stops is incomplete.
  return calendar.holidayDates.length === 0 ? [] : null;
}

/** Holidays from `from` to `to` (both inclusive); throws when a year is missing. */
export function holidaysBetween(
  calendar: HolidayCalendarDates,
  from: string,
  to: string,
): string[] {
  const last = parseDateOnly(to).getUTCFullYear();
  const result: string[] = [];
  for (let year = parseDateOnly(from).getUTCFullYear(); year <= last; year += 1) {
    const dates = yearDates(calendar, year);
    if (!dates) throw new HolidayCalendarIncompleteError(year);
    result.push(...dates.filter((date) => from <= date && date <= to));
  }
  return result;
}

/** For display only: a missing year counts as a year without holidays. */
export function isKnownHoliday(calendar: HolidayCalendarDates, date: string): boolean {
  return yearDates(calendar, parseDateOnly(date).getUTCFullYear())?.includes(date) ?? false;
}
