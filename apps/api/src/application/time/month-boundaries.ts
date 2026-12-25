/**
 * Where a payroll month begins. Stored period bounds are UTC dates; from 2027 the month starts at
 * Berlin midnight of that date, like days everywhere else. Earlier months stay as exported: they
 * are recalculated whenever they are checked, so their edges must not move.
 */
import { berlinDate, berlinMidnight } from './berlin-day.js';

const DAY_MS = 86_400_000;
/** The last month edge that stays at UTC midnight, so no hour belongs to two months. */
const LAST_UTC_EDGE = Date.parse('2027-01-01T00:00:00.000Z');

/**
 * The instant at which work on a date marker starts to count. A marker is a UTC midnight; anything
 * else is already an instant and stays.
 */
export function boundaryInstant(marker: Date): Date {
  if (marker.getTime() <= LAST_UTC_EDGE || marker.getTime() % DAY_MS !== 0) return marker;
  return berlinMidnight(marker.toISOString().slice(0, 10));
}

/** An instant in the coordinates of the stored period bounds, to find the periods it lies in. */
export function periodCoordinate(instant: Date): Date {
  return instant.getTime() < LAST_UTC_EDGE
    ? instant
    : new Date(`${berlinDate(instant)}T00:00:00.000Z`);
}

/** The stored inclusive bounds of a period, moved to the instants that work is compared with. */
export function periodInstants(period: { periodStart: Date; periodEnd: Date }) {
  const nextDay = new Date(period.periodEnd);
  nextDay.setUTCHours(24, 0, 0, 0);
  const inclusiveGap = nextDay.getTime() - period.periodEnd.getTime();
  return {
    periodStart: boundaryInstant(period.periodStart),
    periodEnd: new Date(boundaryInstant(nextDay).getTime() - inclusiveGap),
  };
}
