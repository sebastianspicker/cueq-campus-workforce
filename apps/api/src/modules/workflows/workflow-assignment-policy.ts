/** Owns persisted workflow-policy resolution and versioning behind the routing lock. */
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma, WorkflowPolicy } from '@cueq/database';
import type { WorkflowType } from '@cueq/database';
import type { WorkflowPolicyUpsert } from '@cueq/contracts';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import { lockPolicyWritesExclusive } from '../../platform/transactions/transaction-lock.helper.js';
import { isRoleAllowedForType } from '../../application/authorization/request-standing.js';
import { DEFAULT_POLICIES } from './workflow-routing-policy.js';

/**
 * Advisory-lock scope for workflow routing. Routing/escalation take it shared, policy and delegation
 * writers exclusive (blocking). Lock order: this scope before any person lock.
 */
export const WORKFLOW_ROUTING_LOCK_SCOPE = 'workflow-routing';

type PolicyStore = Pick<PrismaService, 'workflowPolicy'>;
type PolicyAudit = Pick<AuditHelper, 'appendAudit'>;

export async function ensureWorkflowPolicyInTransaction(
  tx: Prisma.TransactionClient,
  type: WorkflowType,
): Promise<WorkflowPolicy> {
  const existing = await tx.workflowPolicy.findFirst({
    where: { type, activeTo: null },
    orderBy: { activeFrom: 'desc' },
  });
  if (existing) {
    return existing;
  }

  // Per-type blocking lock serializes default creation without needing the routing write lock.
  await lockPolicyWritesExclusive(tx, `${WORKFLOW_ROUTING_LOCK_SCOPE}-default:${type}`);
  const created = await tx.workflowPolicy.findFirst({
    where: { type, activeTo: null },
    orderBy: { activeFrom: 'desc' },
  });
  if (created) {
    return created;
  }

  const defaultPolicy = DEFAULT_POLICIES[type];
  return tx.workflowPolicy.create({
    data: {
      type,
      escalationDeadlineHours: defaultPolicy.escalationDeadlineHours,
      escalationRoles: defaultPolicy.escalationRoles,
      maxDelegationDepth: defaultPolicy.maxDelegationDepth,
      activeFrom: new Date(),
    },
  });
}

export function getActiveWorkflowPolicy(prisma: PolicyStore, type: WorkflowType) {
  return prisma.workflowPolicy.findFirst({
    where: { type, activeTo: null },
    orderBy: { activeFrom: 'desc' },
  });
}

export function listActiveWorkflowPolicies(prisma: PolicyStore) {
  return prisma.workflowPolicy.findMany({
    where: { activeTo: null },
    orderBy: { type: 'asc' },
  });
}

export async function listWorkflowPolicyHistory(prisma: PolicyStore, type: WorkflowType) {
  const entries = await prisma.workflowPolicy.findMany({
    where: { type },
    orderBy: { activeFrom: 'desc' },
  });
  return { entries, total: entries.length };
}

export async function upsertWorkflowPolicy(
  prisma: Pick<PrismaService, '$transaction'>,
  auditHelper: PolicyAudit,
  type: WorkflowType,
  payload: WorkflowPolicyUpsert,
  actorId?: string,
) {
  const invalidRole = payload.escalationRoles.find((role) => !isRoleAllowedForType(role, type));
  if (invalidRole) {
    throw new BadRequestException(
      `Escalation role ${invalidRole} cannot be used for workflow type ${type}.`,
    );
  }

  return prisma.$transaction(async (tx) => {
    await lockPolicyWritesExclusive(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
    // One instant ends the old version and starts the new one, taken in the order of the changes.
    const now = new Date();

    const previous = await tx.workflowPolicy.findMany({
      where: { type, activeTo: null },
      orderBy: { activeFrom: 'desc' },
    });
    if (
      payload.expectedPolicyId !== undefined &&
      payload.expectedPolicyId !== (previous[0]?.id ?? null)
    ) {
      throw new ConflictException({
        code: 'WORKFLOW_POLICY_CHANGED',
        message: 'Someone else changed this rule in the meantime. Reload it and try again.',
      });
    }

    await tx.workflowPolicy.updateMany({
      where: { type, activeTo: null },
      data: { activeTo: now },
    });

    const created = await tx.workflowPolicy.create({
      data: {
        type,
        escalationDeadlineHours: payload.escalationDeadlineHours,
        escalationRoles: payload.escalationRoles,
        maxDelegationDepth: payload.maxDelegationDepth,
        activeFrom: now,
      },
    });

    if (actorId) {
      await auditHelper.appendAudit(
        {
          actorId,
          action: 'WORKFLOW_POLICY_UPDATED',
          entityType: 'WorkflowPolicy',
          entityId: created.id,
          before: previous.map((entry) => ({
            id: entry.id,
            escalationDeadlineHours: entry.escalationDeadlineHours,
            escalationRoles: entry.escalationRoles,
            maxDelegationDepth: entry.maxDelegationDepth,
            activeFrom: entry.activeFrom.toISOString(),
          })),
          after: {
            id: created.id,
            type: created.type,
            escalationDeadlineHours: created.escalationDeadlineHours,
            escalationRoles: created.escalationRoles,
            maxDelegationDepth: created.maxDelegationDepth,
            activeFrom: created.activeFrom.toISOString(),
          },
        },
        tx,
      );
    }

    return created;
  });
}
