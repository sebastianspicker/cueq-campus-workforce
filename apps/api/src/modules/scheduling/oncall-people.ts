/** Who can be put on call in a unit, by name, for those who may plan rotations there. */
import { ForbiddenException } from '@nestjs/common';
import { type Prisma } from '@cueq/database';
import { OnCallPeopleQuerySchema } from '@cueq/contracts';
import { berlinToday } from '../../application/authorization/current-staff.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { APPROVAL_ROLES, HR_LIKE_ROLES } from '../people/public.js';

export async function listOnCallPeople(
  db: Pick<Prisma.TransactionClient, 'employmentAssignment'>,
  user: AuthenticatedIdentity,
  actor: { organizationUnitId: string },
  query: unknown,
) {
  const { organizationUnitId } = parseRequest(OnCallPeopleQuerySchema, query);
  // The same scope as for creating a rotation.
  const ownUnit = organizationUnitId === actor.organizationUnitId;
  if (!APPROVAL_ROLES.has(user.role) || (!HR_LIKE_ROLES.has(user.role) && !ownUnit)) {
    throw new ForbiddenException('Team leads and shift planners can only plan their own unit.');
  }
  const today = berlinToday(new Date());
  const appointments = await db.employmentAssignment.findMany({
    where: {
      OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: today } }],
      terms: {
        some: {
          organizationUnitId,
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }],
        },
      },
    },
    orderBy: [{ person: { lastName: 'asc' } }, { person: { firstName: 'asc' } }, { id: 'asc' }],
    take: 1000,
    select: {
      id: true,
      label: true,
      personId: true,
      person: { select: { firstName: true, lastName: true } },
    },
  });
  return {
    items: appointments.map(({ id, label, personId, person }) => ({
      assignmentId: id,
      personId,
      label,
      firstName: person.firstName,
      lastName: person.lastName,
    })),
  };
}
