/** The pure parts of the projects screen. */
import {
  addCalendarDays,
  berlinInstant,
  monthBounds,
} from '../../../shared/time/calendar-defaults';
import { formatHours } from '../../../shared/time/format';

/** Minutes for "3:30" or "3", or null if the text is neither. */
export function parseDuration(text: string): number | null {
  const match = /^(\d{1,4})(?::([0-5]\d))?$/u.exec(text.trim());
  const minutes = match ? Number(match[1]) * 60 + Number(match[2] ?? 0) : 0;
  return minutes > 0 ? minutes : null;
}

export const duration = (minutes: number) => formatHours(minutes / 60);

/** The instants a Berlin month starts and ends at. */
export function monthInstants(month: string): { from: string; to: string } {
  const { first, last } = monthBounds(month);
  return {
    from: berlinInstant(first, '00:00'),
    to: berlinInstant(addCalendarDays(last, 1), '00:00'),
  };
}

/**
 * The API replaces the minutes a booking has on a project, so more time for the same project is
 * sent as the new total.
 */
export function totalMinutes(
  allocations: ReadonlyArray<{ bookingId: string; projectId: string; minutes: number }>,
  bookingId: string,
  projectId: string,
  added: number,
): number {
  const existing = allocations.find(
    (entry) => entry.bookingId === bookingId && entry.projectId === projectId,
  );
  return added + (existing?.minutes ?? 0);
}

/** Memberships run from a day to the end of a day; the end is stored as the start of the next. */
export function membershipInterval(firstDay: string, lastDay: string) {
  return {
    effectiveFrom: `${firstDay}T00:00:00.000Z`,
    effectiveTo: lastDay ? `${addCalendarDays(lastDay, 1)}T00:00:00.000Z` : null,
  };
}

export function membershipDays(member: { effectiveFrom: string; effectiveTo: string | null }) {
  return {
    first: member.effectiveFrom.slice(0, 10),
    last: member.effectiveTo
      ? new Date(Date.parse(member.effectiveTo) - 1).toISOString().slice(0, 10)
      : null,
  };
}

/** Only a membership that runs now can be ended now. */
export function canEndMembership(
  member: { effectiveFrom: string; effectiveTo: string | null },
  now: number = Date.now(),
): boolean {
  return (
    Date.parse(member.effectiveFrom) < now &&
    (!member.effectiveTo || Date.parse(member.effectiveTo) > now)
  );
}
