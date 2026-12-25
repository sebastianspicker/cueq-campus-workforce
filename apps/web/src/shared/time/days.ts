/** Turning calendar days into the exclusive ends the API stores, and back. */
import { addCalendarDays } from './calendar-defaults';

/** The stored end for a last day that still counts: midnight UTC of the day after. */
export function exclusiveEnd(lastDay: string): string {
  return `${addCalendarDays(lastDay, 1)}T00:00:00.000Z`;
}

/** The last day that counts for a stored exclusive end. */
export function lastDay(end: string): string {
  return new Date(Date.parse(end) - 1).toISOString().slice(0, 10);
}
