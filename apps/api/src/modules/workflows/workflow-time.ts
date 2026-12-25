/** Provides workflow timestamp serialization and deadline calculation. */
import type { Prisma } from '@cueq/database';
import { HolidayCalendarIncompleteError, holidaysBetween } from '@cueq/domain';
import { berlinToday, currentTermWhere } from '../../application/authorization/current-staff.js';
import {
  addDays,
  berlinDate,
  berlinMidnight,
  isoWeekday,
} from '../../application/time/berlin-day.js';

/** Serializes workflow timestamps consistently for API and audit payloads. */
export function toIso(date: Date): string {
  return date.toISOString();
}

/**
 * Advances a deadline by hours of working days, so that nobody loses a request over a weekend or a
 * holiday. Nights of a working day count: 48 hours are two working days.
 */
function addWorkingHours(base: Date, hours: number, holidays: Set<string>): Date {
  let from = base.getTime();
  let left = hours * 3_600_000;
  for (let day = berlinDate(base); ; day = addDays(day, 1)) {
    const dayEnd = berlinMidnight(addDays(day, 1)).getTime();
    if (isoWeekday(day) <= 5 && !holidays.has(day)) {
      if (left < dayEnd - from) return new Date(from + left);
      left -= dayEnd - from;
    }
    from = dayEnd;
  }
}

/** The deadline by the holiday calendar of the appointment, or of the requester's current one. */
export async function workflowDueAt(
  db: Pick<Prisma.TransactionClient, 'employmentTerm'>,
  of: { requesterId: string; assignmentId?: string | null },
  from: Date,
  hours: number,
): Promise<Date> {
  const term = await db.employmentTerm.findFirst({
    where: of.assignmentId
      ? {
          assignmentId: of.assignmentId,
          OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: berlinToday(from) } }],
        }
      : { AND: [currentTermWhere(from), { assignment: { personId: of.requesterId } }] },
    orderBy: { effectiveFrom: { sort: 'desc', nulls: 'last' } },
    select: { holidayCalendar: { select: { holidayDates: true, region: true } } },
  });
  return addWorkingHours(from, hours, holidaysFor(term?.holidayCalendar, from, hours));
}

function holidaysFor(
  calendar: Parameters<typeof holidaysBetween>[0] | undefined,
  from: Date,
  hours: number,
): Set<string> {
  if (!calendar) return new Set();
  const first = berlinDate(from);
  // Weekends and holidays stretch the span to less than twice its working days plus a month.
  const last = addDays(first, Math.ceil(hours / 24) * 2 + 31);
  try {
    return new Set(holidaysBetween(calendar, first, last));
  } catch (error) {
    // A year nobody has entered yet must not stop a request; its weekends still count.
    if (error instanceof HolidayCalendarIncompleteError) return new Set();
    throw error;
  }
}
