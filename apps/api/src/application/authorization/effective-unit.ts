/**
 * A person has one unit for rights and routing: that of today's term of their oldest current
 * appointment. The person record only counts for people without any appointment.
 */
import type { Prisma, Role } from '@cueq/database';
import { berlinToday, currentStaffWhere, currentTermWhere } from './current-staff.js';

/** Matches no unit, so someone whose appointments are all over or yet to start gets no unit rights. */
const NO_UNIT = '';

/** The appointments that effectiveUnitId decides from, to be selected or included with the person. */
export function unitAppointments(now = new Date()) {
  return {
    orderBy: [
      { employmentStartDate: { sort: 'asc', nulls: 'first' } },
      { createdAt: 'asc' },
      { id: 'asc' },
    ],
    select: {
      employmentStartDate: true,
      employmentEndDate: true,
      terms: {
        where: currentTermWhere(now),
        select: { organizationUnitId: true },
        take: 1,
      },
    },
  } satisfies Prisma.Person$employmentAssignmentsArgs;
}

export function effectiveUnitId(
  person: {
    organizationUnitId: string;
    employmentAssignments: Array<{
      employmentStartDate: Date | null;
      employmentEndDate: Date | null;
      terms: Array<{ organizationUnitId: string }>;
    }>;
  },
  now = new Date(),
): string {
  if (!person.employmentAssignments.length) return person.organizationUnitId;
  const today = berlinToday(now);
  const current = person.employmentAssignments.find(
    (appointment) =>
      (!appointment.employmentStartDate || appointment.employmentStartDate <= today) &&
      (!appointment.employmentEndDate || appointment.employmentEndDate >= today),
  );
  return current?.terms[0]?.organizationUnitId ?? NO_UNIT;
}

/**
 * Current staff matching the filter, oldest record first, each with their effective unit.
 * With a unit, only those whose effective unit it is.
 */
export async function currentPeople(
  db: Pick<Prisma.TransactionClient, 'person'>,
  filter: { ids?: string[]; roles?: Role[]; organizationUnitId?: string; excludeId?: string },
  now = new Date(),
): Promise<Array<{ id: string; role: Role; organizationUnitId: string }>> {
  const unit = filter.organizationUnitId;
  if (unit === NO_UNIT) return [];
  const people = await db.person.findMany({
    where: {
      id: { in: filter.ids, not: filter.excludeId },
      role: { in: filter.roles },
      AND: [
        currentStaffWhere(now),
        // Narrows the candidates only; which unit is effective is decided below.
        unit === undefined
          ? {}
          : {
              OR: [
                { organizationUnitId: unit, employmentAssignments: { none: {} } },
                {
                  employmentAssignments: {
                    some: { terms: { some: { organizationUnitId: unit } } },
                  },
                },
              ],
            },
      ],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      role: true,
      organizationUnitId: true,
      employmentAssignments: unitAppointments(now),
    },
  });
  return people
    .map((person) => ({
      id: person.id,
      role: person.role,
      organizationUnitId: effectiveUnitId(person, now),
    }))
    .filter((person) => unit === undefined || person.organizationUnitId === unit);
}
