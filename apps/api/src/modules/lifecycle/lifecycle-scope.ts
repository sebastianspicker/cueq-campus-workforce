/** Who sees and completes a task: whoever is responsible for it, and those who manage the checklist. */
import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import type { HrCapability } from '@cueq/contracts';
import {
  activeGrantSql,
  currentStaffSql,
  grantsSql,
} from '../../application/authorization/current-staff.js';

type ScopeClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

function activeGrant(actorId: string | Prisma.Sql, capability: HrCapability) {
  return Prisma.sql`g."granteeId" = ${actorId} AND g.capability = ${capability}
    AND ${activeGrantSql()}`;
}

/**
 * Responsibility needs no grant, but ends with the last appointment. Enclosing SQL must bind
 * lifecycle_tasks as t and lifecycle_instances as i.
 */
export function lifecycleTaskScope(actorId: string | Prisma.Sql) {
  return Prisma.sql`(
    (${currentStaffSql(Prisma.sql`${actorId}`, new Date())}
      AND (t."responsiblePersonId" = ${actorId} OR EXISTS (
        SELECT 1 FROM task_group_members gm
        WHERE gm."groupId" = t."responsibleGroupId" AND gm."personId" = ${actorId}
      )))
    OR EXISTS (SELECT 1 FROM ${grantsSql()} WHERE ${activeGrant(actorId, 'lifecycle.manage')}
      AND (g.scope = 'GLOBAL' OR (g.scope = 'PERSON' AND g."targetId" = i."personId")
        OR (g.scope = 'ORGANIZATION' AND g."targetId" = i."organizationUnitId")))
  )`;
}

export async function assertLifecycleTaskScope(tx: ScopeClient, actorId: string, taskId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT t.id FROM lifecycle_tasks t
    JOIN lifecycle_instances i ON i.id = t."instanceId"
    WHERE t.id = ${taskId} AND ${lifecycleTaskScope(actorId)} LIMIT 1
  `);
  if (!rows.length) throw new ForbiddenException('Lifecycle task is unavailable in scope.');
}

/**
 * Responsible people who cannot see their task because no appointment of theirs is running. Who
 * belongs to a group is known only to those who manage all checklists.
 */
export async function responsibleWithoutAccess(
  tx: ScopeClient,
  instanceId: string,
  withGroupMembers: boolean,
) {
  const rows = await tx.$queryRaw<Array<{ personId: string }>>(Prisma.sql`
    SELECT DISTINCT r."personId" FROM (
      SELECT own.id AS "taskId", own."responsiblePersonId" AS "personId"
      FROM lifecycle_tasks own
      WHERE own."instanceId" = ${instanceId} AND own."responsiblePersonId" IS NOT NULL
      UNION
      SELECT shared.id, member."personId" FROM lifecycle_tasks shared
      JOIN task_group_members member ON member."groupId" = shared."responsibleGroupId"
      WHERE shared."instanceId" = ${instanceId} AND ${withGroupMembers}
    ) r
    JOIN lifecycle_tasks t ON t.id = r."taskId"
    JOIN lifecycle_instances i ON i.id = t."instanceId"
    WHERE NOT ${lifecycleTaskScope(Prisma.sql`r."personId"`)}
    ORDER BY r."personId"
  `);
  return rows.map((row) => row.personId);
}

/** Enclosing SQL must bind lifecycle_instances as i. */
export function lifecycleInstanceScope(actorId: string) {
  return Prisma.sql`EXISTS (SELECT 1 FROM ${grantsSql()}
    WHERE ${activeGrant(actorId, 'lifecycle.manage')}
      AND (g.scope = 'GLOBAL' OR (g.scope = 'PERSON' AND g."targetId" = i."personId")
        OR (g.scope = 'ORGANIZATION' AND g."targetId" = i."organizationUnitId")))`;
}

export async function assertLifecycleInstanceScope(
  tx: ScopeClient,
  actorId: string,
  instanceId: string,
) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT i.id FROM lifecycle_instances i
    WHERE i.id = ${instanceId} AND ${lifecycleInstanceScope(actorId)} LIMIT 1
  `);
  if (!rows.length) throw new ForbiddenException('Lifecycle instance is unavailable in scope.');
}

export async function assertLifecycleActivationScope(
  tx: ScopeClient,
  actorId: string,
  personId: string,
  assignmentId: string,
  from: Date,
  to: Date,
) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT a.id FROM employment_assignments a
    JOIN employment_terms t ON t."assignmentId" = a.id
    WHERE a.id = ${assignmentId} AND a."personId" = ${personId}
      AND (a."employmentStartDate" IS NULL OR a."employmentStartDate" <= ${from})
      AND (a."employmentEndDate" IS NULL OR a."employmentEndDate" >= ${from})
      AND (t."effectiveFrom" IS NULL OR t."effectiveFrom" <= ${from})
      AND (t."effectiveTo" IS NULL OR t."effectiveTo" >= ${to})
      AND EXISTS (SELECT 1 FROM ${grantsSql()}
        WHERE ${activeGrant(actorId, 'lifecycle.manage')}
          AND (g.scope = 'GLOBAL' OR (g.scope = 'PERSON' AND g."targetId" = a."personId")
            OR (g.scope = 'ORGANIZATION' AND g."targetId" = t."organizationUnitId")))
    LIMIT 1
  `);
  if (!rows.length) {
    throw new ForbiddenException('Lifecycle assignment is unavailable in scope.');
  }
}
