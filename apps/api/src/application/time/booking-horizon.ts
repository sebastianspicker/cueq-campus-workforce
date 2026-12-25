/** Bookings record work that was done: no writer accepts a time beyond tomorrow. */
import { BadRequestException } from '@nestjs/common';
import { addDays, berlinDate, berlinMidnight } from './berlin-day.js';

/** Tomorrow includes its closing midnight, at which a night shift may end. */
export function isAfterTomorrow(instant: Date, now = new Date()): boolean {
  return instant > berlinMidnight(addDays(berlinDate(now), 2));
}

export function assertNotAfterTomorrow(...instants: Array<Date | null | undefined>): void {
  if (instants.some((instant) => instant && isAfterTomorrow(instant))) {
    throw new BadRequestException({
      code: 'BOOKING_IN_FUTURE',
      message: 'A booking cannot lie after tomorrow. Check the date and time.',
    });
  }
}
