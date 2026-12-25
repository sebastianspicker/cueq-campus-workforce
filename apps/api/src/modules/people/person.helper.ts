/** Resolves authenticated identities to verified personnel records. */
import { Inject, Injectable } from '@nestjs/common';
import { currentStaffWhere } from '../../application/authorization/current-staff.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { resolveAuthenticatedPerson } from '../../platform/auth/resolve-authenticated-person.js';

/**
 * Resolves the Person entity for an authenticated user.
 *
 * The identity-provider subject is matched to id or externalId. An e-mail address never
 * establishes an identity binding.
 */
@Injectable()
export class PersonHelper {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async personForUser(user: AuthenticatedIdentity) {
    return resolveAuthenticatedPerson(this.prisma, user);
  }

  /** Whether an appointment names this person as supervisor while they work here. */
  async supervises(personId: string): Promise<boolean> {
    const term = await this.prisma.employmentTerm.findFirst({
      where: { supervisorId: personId, supervisor: currentStaffWhere() },
      select: { id: true },
    });
    return term !== null;
  }
}
