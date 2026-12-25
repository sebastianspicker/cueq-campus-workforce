/** Resolves verified external identities to local persons. */
import { NotFoundException } from '@nestjs/common';
import { Role, type Person } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { currentStaffWhere } from '../../application/authorization/current-staff.js';
import {
  effectiveUnitId,
  unitAppointments,
} from '../../application/authorization/effective-unit.js';
import type { AuthenticatedIdentity } from './auth.types.js';

/**
 * Finds the local person for a verified subject. The e-mail address does not decide: HR and the
 * identity provider change it on different days, and nobody must be locked out in between.
 * Role and unit are the effective ones: guards and services must not read them from anywhere else.
 */
export async function resolveAuthenticatedPerson(
  prisma: PrismaService,
  user: Pick<AuthenticatedIdentity, 'subject' | 'personId'>,
) {
  const include = { employmentAssignments: unitAppointments() };

  if (user.personId) {
    const personById = await prisma.person.findUnique({ where: { id: user.personId }, include });

    if (!personById) {
      throw new NotFoundException('Authenticated person was not found.');
    }

    return withCurrentRights(prisma, personById);
  }

  const personBySubject =
    (await prisma.person.findUnique({ where: { id: user.subject }, include })) ??
    (await prisma.person.findUnique({ where: { externalId: user.subject }, include }));

  if (personBySubject) {
    return withCurrentRights(prisma, personBySubject);
  }

  throw new NotFoundException('Authenticated person was not found.');
}

async function withCurrentRights(
  prisma: PrismaService,
  { employmentAssignments, ...person }: Person & Parameters<typeof effectiveUnitId>[0],
): Promise<Person> {
  const organizationUnitId = effectiveUnitId({ ...person, employmentAssignments });
  return withCurrentRole(prisma, { ...person, organizationUnitId });
}

/** Accounts often outlive the contract: former staff keep their own data but no other rights. */
async function withCurrentRole<P extends { id: string; role: Role }>(
  prisma: PrismaService,
  person: P,
): Promise<P> {
  if (person.role === Role.EMPLOYEE) return person;
  const current = await prisma.person.findFirst({
    where: { id: person.id, ...currentStaffWhere() },
    select: { id: true },
  });
  return current ? person : { ...person, role: Role.EMPLOYEE };
}
