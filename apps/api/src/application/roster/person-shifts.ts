/** The rostered shifts of people in a time range, across all their appointments and units. */
import type { Prisma } from '@cueq/database';

export async function shiftsOfPeople(
  db: Pick<Prisma.TransactionClient, 'shiftAssignment'>,
  filter: {
    personIds: string[];
    /** Shifts that overlap this range. */
    from: Date;
    to: Date;
    /** Drafts are not yet announced to anyone. */
    publishedOnly?: boolean;
    excludeShiftId?: string;
  },
) {
  return db.shiftAssignment.findMany({
    where: {
      personId: { in: filter.personIds },
      shift: {
        id: filter.excludeShiftId ? { not: filter.excludeShiftId } : undefined,
        startTime: { lt: filter.to },
        endTime: { gt: filter.from },
        roster: filter.publishedOnly ? { status: 'PUBLISHED' } : undefined,
      },
    },
    orderBy: [{ shift: { startTime: 'asc' } }, { id: 'asc' }],
    select: {
      id: true,
      personId: true,
      assignmentId: true,
      shift: {
        select: {
          id: true,
          rosterId: true,
          startTime: true,
          endTime: true,
          shiftType: true,
          roster: {
            select: { organizationUnitId: true, organizationUnit: { select: { name: true } } },
          },
        },
      },
    },
  });
}
