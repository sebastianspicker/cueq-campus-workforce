import { addCalendarDays } from '../../../shared/time/calendar-defaults';
import { localDateTimeInputToIsoInstant } from '../../../shared/time/datetime-local';

/**
 * Berlin times of one day as instants. An end that is not after the start belongs to the next day.
 * Null when a time does not exist on that day or the work has not ended yet.
 */
export function missingBookingRange(
  { day, start, end }: { day: string; start: string; end: string },
  now = Date.now(),
): { startTime: string; endTime: string } | null {
  const startTime = localDateTimeInputToIsoInstant(`${day}T${start}`);
  const lastDay = end > start ? day : addCalendarDays(day, 1);
  const endTime = localDateTimeInputToIsoInstant(`${lastDay}T${end}`);
  if (!startTime || !endTime || startTime >= endTime || Date.parse(endTime) > now) return null;
  return { startTime, endTime };
}
