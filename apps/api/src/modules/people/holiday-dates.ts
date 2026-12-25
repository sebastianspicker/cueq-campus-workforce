/** Holidays of an appointment's calendar, with a conflict HR can act on when a year is missing. */
import { ConflictException } from '@nestjs/common';
import {
  HolidayCalendarIncompleteError,
  holidaysBetween,
  type HolidayCalendarDates,
} from '@cueq/domain';

export function requiredHolidays(
  calendar: HolidayCalendarDates,
  from: string,
  to: string,
): string[] {
  try {
    return holidaysBetween(calendar, from, to);
  } catch (error) {
    if (!(error instanceof HolidayCalendarIncompleteError)) throw error;
    throw new ConflictException({
      code: 'HOLIDAY_CALENDAR_INCOMPLETE',
      message: `The holiday calendar of this appointment has no dates for ${error.year}. HR has to add them first.`,
      year: error.year,
    });
  }
}
