/** Explicit capability checks for new HR features; membership alone grants nothing. */
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import { DefaultCapabilitySchema, type HrCapability } from '@cueq/contracts';
import {
  activeGrantSql,
  currentStaffSql,
  currentStaffWhere,
  grantsSql,
  usableGrantWhere,
} from '../../application/authorization/current-staff.js';
import { PrismaService } from '../../persistence/prisma.service.js';

export type CapabilityResource = {
  personId?: string;
  organizationUnitId?: string;
  projectId?: string;
};
type GrantClient = Pick<
  Prisma.TransactionClient,
  'capabilityGrant' | 'defaultCapability' | 'person'
>;

@Injectable()
export class CapabilityHelper {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Resource identifiers must come from authorized database records, never unverified request metadata. */
  async allows(
    actorId: string,
    capability: HrCapability,
    resource: CapabilityResource,
    tx: GrantClient = this.prisma,
  ): Promise<boolean> {
    const now = new Date();
    const scopes: Prisma.CapabilityGrantWhereInput[] = [{ scope: 'GLOBAL', targetId: null }];
    if (resource.personId === actorId) scopes.push({ scope: 'SELF', targetId: null });
    if (resource.personId) scopes.push({ scope: 'PERSON', targetId: resource.personId });
    if (resource.organizationUnitId)
      scopes.push({ scope: 'ORGANIZATION', targetId: resource.organizationUnitId });
    if (resource.projectId) scopes.push({ scope: 'PROJECT', targetId: resource.projectId });
    const granted = Boolean(
      await tx.capabilityGrant.findFirst({
        where: {
          granteeId: actorId,
          capability,
          revokedAt: null,
          activeFrom: { lte: now },
          AND: [
            { OR: [{ activeTo: null }, { activeTo: { gt: now } }] },
            { OR: scopes },
            usableGrantWhere(now),
          ],
        },
        select: { id: true },
      }),
    );
    if (granted || resource.personId !== actorId) return granted;
    return ownByDefault(tx, actorId, capability, now);
  }

  /**
   * The rights in force for this person in any scope, so that screens offer only what works. Being
   * responsible for a checklist task brings `tasks.read` without a grant.
   */
  async held(actorId: string): Promise<HrCapability[]> {
    const now = new Date();
    const rows = await this.prisma.$queryRaw<Array<{ capability: HrCapability }>>(Prisma.sql`
      SELECT g.capability FROM ${grantsSql(now)}
      WHERE g."granteeId" = ${actorId} AND ${activeGrantSql(now)}
      UNION SELECT 'tasks.read' WHERE ${currentStaffSql(Prisma.sql`${actorId}`, now)} AND (
        EXISTS (SELECT 1 FROM lifecycle_tasks t WHERE t."responsiblePersonId" = ${actorId})
        OR EXISTS (SELECT 1 FROM task_group_members gm WHERE gm."personId" = ${actorId}))
      ORDER BY capability`);
    return rows.map((row) => row.capability);
  }

  /** For shared catalogues without a resource, which every holder of the right has to read. */
  async assertAnyScope(actorId: string, capability: HrCapability): Promise<void> {
    const now = new Date();
    const grant = await this.prisma.capabilityGrant.findFirst({
      where: {
        granteeId: actorId,
        capability,
        revokedAt: null,
        activeFrom: { lte: now },
        AND: [{ OR: [{ activeTo: null }, { activeTo: { gt: now } }] }, usableGrantWhere(now)],
      },
      select: { id: true },
    });
    if (!grant) throw capabilityRequired();
  }

  async assert(
    actorId: string,
    capability: HrCapability,
    resource: CapabilityResource,
    tx: GrantClient = this.prisma,
  ): Promise<void> {
    if (!(await this.allows(actorId, capability, resource, tx))) {
      throw capabilityRequired();
    }
  }
}

/** The default right of grantsSql: current staff, for their own data only. */
async function ownByDefault(
  tx: GrantClient,
  actorId: string,
  capability: HrCapability,
  now: Date,
): Promise<boolean> {
  if (!DefaultCapabilitySchema.safeParse(capability).success) return false;
  if (!(await tx.defaultCapability.findUnique({ where: { capability } }))) return false;
  return Boolean(
    await tx.person.findFirst({
      where: { id: actorId, AND: [currentStaffWhere(now)] },
      select: { id: true },
    }),
  );
}

function capabilityRequired() {
  return new ForbiddenException({
    code: 'CAPABILITY_REQUIRED',
    message: 'An explicit scope grant is required for this action.',
  });
}
