/** Builds persistence predicates for detecting overlapping bookings. */
import type { Prisma } from '@cueq/database';

/** An open booking older than this was forgotten, not worked: its real end needs a correction. */
export const MAX_RUNNING_BOOKING_MS = 16 * 60 * 60 * 1000;

/**
 * Matches open or completed bookings whose half-open interval intersects the candidate booking.
 * A forgotten open booking occupies its first 16 hours, so it cannot block every later day.
 */
export function bookingOverlapWhere(input: {
  personId: string;
  startTime: Date;
  endTime: Date | null;
}): Prisma.BookingWhereInput {
  return {
    personId: input.personId,
    ...(input.endTime ? { startTime: { lt: input.endTime } } : {}),
    OR: [
      {
        endTime: null,
        startTime: { gt: new Date(input.startTime.getTime() - MAX_RUNNING_BOOKING_MS) },
      },
      { endTime: { gt: input.startTime } },
    ],
  };
}
