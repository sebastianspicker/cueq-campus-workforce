/** SQL scope predicate for personnel reads, shared by lists and individual access. */
import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import type { HrCapability } from '@cueq/contracts';
import {
  activeGrantSql,
  currentTermSql,
  grantsSql,
} from '../../application/authorization/current-staff.js';

type Client = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** The enclosing query must bind persons as p. Organizational access uses current terms. */
export function personnelScope(actorId: string, capability: HrCapability) {
  const now = new Date();
  return Prisma.sql`EXISTS (
    SELECT 1 FROM ${grantsSql(now)}
    WHERE g."granteeId" = ${actorId} AND g.capability = ${capability}
      AND ${activeGrantSql(now)}
      AND (
        g.scope = 'GLOBAL' OR (g.scope = 'SELF' AND p.id = ${actorId})
        OR (g.scope = 'PERSON' AND g."targetId" = p.id)
        OR (g.scope = 'ORGANIZATION' AND EXISTS (
          SELECT 1 FROM "employment_assignments" a
          JOIN "employment_terms" t ON t."assignmentId" = a.id
          WHERE a."personId" = p.id AND t."organizationUnitId" = g."targetId"
            AND ${currentTermSql(now)}
        ))
      )
  )`;
}

export async function assertPersonnelScope(
  tx: Client,
  actorId: string,
  capability: HrCapability,
  personId: string,
) {
  await assertPersonnelScopes(tx, actorId, capability, [personId]);
}

/** The same check for many different people with one query. */
export async function assertPersonnelScopes(
  tx: Client,
  actorId: string,
  capability: HrCapability,
  personIds: string[],
) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p.id FROM persons p
    WHERE p.id IN (${Prisma.join(personIds)}) AND ${personnelScope(actorId, capability)}
  `);
  // The same response covers missing and restricted resources.
  if (rows.length < personIds.length)
    throw new ForbiddenException('An explicit personnel scope grant is required.');
}
