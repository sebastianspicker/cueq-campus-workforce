/** The first grants of a new installation, since nobody can grant rights to themselves. */
import type { HrCapability } from '@cueq/contracts';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AuditHelper } from '../audit/public.js';

const ACTOR = 'system:bootstrap';

export async function bootstrapCapabilityGrants(
  prisma: Pick<PrismaService, '$transaction'>,
  audit: Pick<AuditHelper, 'appendAudit'>,
  input: { granteeId: string; capabilities: HrCapability[]; reason: string; apply: boolean },
) {
  const { granteeId, reason } = input;
  const capabilities = [...new Set(input.capabilities)];
  return prisma.$transaction(async (tx) => {
    await lockPersonWrites(tx, [granteeId]);
    if (!(await tx.person.findUnique({ where: { id: granteeId }, select: { id: true } })))
      throw new Error('Grant recipient not found.');
    const now = new Date();
    const active = await tx.capabilityGrant.count({
      where: { revokedAt: null, OR: [{ activeTo: null }, { activeTo: { gt: now } }] },
    });
    if (active)
      throw new Error(
        'This installation already has active grants. An administrator has to grant further rights in the application.',
      );
    const report = { dryRun: !input.apply, granteeId, capabilities };
    if (!input.apply) return report;
    for (const capability of capabilities) {
      const data = {
        granteeId,
        capability,
        scope: 'GLOBAL',
        targetId: null,
        activeFrom: now,
        activeTo: null,
      };
      const grant = await tx.capabilityGrant.create({
        data: { ...data, grantedById: ACTOR, reason },
      });
      await audit.appendAudit(
        {
          actorId: ACTOR,
          action: 'CAPABILITY_GRANTED',
          entityType: 'CapabilityGrant',
          entityId: grant.id,
          after: { ...data, activeFrom: now.toISOString() },
          reason,
        },
        tx,
      );
    }
    return report;
  });
}
