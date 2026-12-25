/** What the rest before a shift has to fit around; the roster and the on-call rest check share it. */
import type { Prisma } from '@cueq/database';
import { WORKING_TIME_CATEGORIES } from '@cueq/contracts';
import type { OnCallRestInput } from '@cueq/domain';

export type Span = { startTime: Date; endTime: Date };
/** A booking of working time; a DEPLOYMENT booking is a call-out in itself. */
export type BookedWork = Span & { isCallOut: boolean };

const DAY_MS = 86_400_000;
/** How far back previous work is looked for, so that a weekend off still shows as rest. */
export const REST_LOOKBACK_MS = 7 * DAY_MS;

/** The working time booked by any of these people in a range, with one query. */
export async function bookedWork(
  db: Pick<Prisma.TransactionClient, 'booking'>,
  filter: { personIds: string[]; from: Date; to: Date },
): Promise<Array<BookedWork & { personId: string }>> {
  const bookings = await db.booking.findMany({
    where: {
      personId: { in: filter.personIds },
      startTime: { lt: filter.to },
      endTime: { gt: filter.from },
      timeType: { category: { in: [...WORKING_TIME_CATEGORIES] } },
    },
    select: {
      personId: true,
      startTime: true,
      endTime: true,
      timeType: { select: { category: true } },
    },
  });
  return bookings.flatMap(({ personId, startTime, endTime, timeType }) =>
    endTime
      ? [{ personId, startTime, endTime, isCallOut: timeType.category === 'DEPLOYMENT' }]
      : [],
  );
}

const instants = ({ startTime, endTime }: Span) => ({
  start: startTime.toISOString(),
  end: endTime.toISOString(),
});

/** Planned and booked work around a shift, across all appointments: rest follows the person. */
export function restInput(
  shift: { startTime: Date; endTime?: Date },
  known: { deployments: Span[]; bookings: BookedWork[]; shifts: Span[] },
): OnCallRestInput {
  return {
    nextShiftStart: shift.startTime.toISOString(),
    nextShiftEnd: shift.endTime?.toISOString(),
    work: [...known.shifts, ...known.bookings.filter(({ isCallOut }) => !isCallOut)].map(instants),
    deployments: [...known.deployments, ...known.bookings.filter(({ isCallOut }) => isCallOut)].map(
      instants,
    ),
  };
}
