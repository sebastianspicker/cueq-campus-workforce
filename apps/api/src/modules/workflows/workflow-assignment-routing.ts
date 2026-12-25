/** Resolves base approvers and substitute chains for workflow submissions. */
import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { Role, WorkflowStatus, WorkflowType } from '@cueq/database';
import { transitionWorkflow } from '@cueq/domain';
import { currentPeople } from '../../application/authorization/effective-unit.js';
import {
  isRoleAllowedForType,
  supervisorDecides,
} from '../../application/authorization/request-standing.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import {
  ensureWorkflowPolicyInTransaction,
  WORKFLOW_ROUTING_LOCK_SCOPE,
} from './workflow-assignment-policy.js';
import { lockPolicyReadsShared } from '../../platform/transactions/transaction-lock.helper.js';
import type { WorkflowAssignmentInput, WorkflowAssignmentResult } from './workflow-contracts.js';
import { appendTrail } from './workflow-persistence-normalization.js';
import { toIso, workflowDueAt } from './workflow-time.js';

type PersonStore = Pick<PrismaService, 'person'>;
type DelegationStore = Pick<PrismaService, 'person' | 'workflowDelegationRule'>;

/** The requester and everyone the request is about. */
function barredFrom(input: WorkflowAssignmentInput): string[] {
  return [input.requesterId, ...(input.subjectPersonIds ?? [])];
}

/** Oldest current person with one of the roles; an undefined unit searches globally, never as fallback. */
export async function firstPersonByRoles(
  roles: Role[],
  organizationUnitId: string | undefined,
  excludeIds: string[],
  db: PersonStore,
): Promise<string | null> {
  const people = await currentPeople(db, { roles, organizationUnitId });
  return people.find((person) => !excludeIds.includes(person.id))?.id ?? null;
}

async function isUsablePreferredApprover(
  input: WorkflowAssignmentInput,
  db: PersonStore,
): Promise<boolean> {
  if (!input.preferredApproverId || barredFrom(input).includes(input.preferredApproverId)) {
    return false;
  }
  const [preferred] = await currentPeople(db, { ids: [input.preferredApproverId] });
  return Boolean(
    preferred &&
    (isRoleAllowedForType(preferred.role, input.type) || supervisorDecides(input.type)),
  );
}

async function resolveBaseApprover(
  input: WorkflowAssignmentInput,
  db: PersonStore,
): Promise<string | null> {
  const barred = barredFrom(input);
  if (input.hrOnly) {
    return (
      (await firstPersonByRoles([Role.HR], undefined, barred, db)) ??
      (await firstPersonByRoles([Role.ADMIN], undefined, barred, db))
    );
  }
  if (await isUsablePreferredApprover(input, db)) {
    return input.preferredApproverId ?? null;
  }

  const unitId = input.requesterOrganizationUnitId;
  const hrRoles = [Role.HR, Role.ADMIN];
  if (input.type === WorkflowType.POST_CLOSE_CORRECTION) {
    return firstPersonByRoles(hrRoles, undefined, barred, db);
  }

  const leadRole = input.type === WorkflowType.SHIFT_SWAP ? Role.SHIFT_PLANNER : Role.TEAM_LEAD;
  return (
    (await firstPersonByRoles([leadRole], unitId, barred, db)) ??
    (await firstPersonByRoles(hrRoles, unitId, barred, db)) ??
    (await firstPersonByRoles(hrRoles, undefined, barred, db))
  );
}

/**
 * The approver and whoever their substitute rules hand the request to, one after the other. It ends
 * with somebody who has no usable substitute, before a circle, or at the depth limit.
 */
export async function followSubstitutes(
  db: DelegationStore,
  input: {
    approverId: string;
    barred: string[];
    workflowType: WorkflowType;
    organizationUnitId: string;
    at: Date;
    maxDepth: number;
    /** A rule must not hand a decision of HR to a team lead. */
    withinHr: boolean;
  },
): Promise<string[]> {
  const chain = [input.approverId];
  let delegatorId = input.approverId;

  while (chain.length <= input.maxDepth) {
    const rules = await db.workflowDelegationRule.findMany({
      where: {
        delegatorId,
        isActive: true,
        OR: [{ workflowType: null }, { workflowType: input.workflowType }],
        AND: [
          {
            OR: [{ organizationUnitId: null }, { organizationUnitId: input.organizationUnitId }],
          },
          {
            activeFrom: { lte: input.at },
          },
          {
            OR: [{ activeTo: null }, { activeTo: { gte: input.at } }],
          },
        ],
      },
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
    });
    if (rules.length === 0) break;

    const delegates = await currentPeople(db, { ids: rules.map((rule) => rule.delegateId) });
    const usable = new Set(
      delegates
        .filter(
          ({ id, role }) =>
            !chain.includes(id) &&
            !input.barred.includes(id) &&
            isRoleAllowedForType(role, input.workflowType) &&
            (!input.withinHr || HR_LIKE_ROLES.has(role)),
        )
        .map((delegate) => delegate.id),
    );
    const next = rules.find((rule) => usable.has(rule.delegateId));
    if (!next) break;

    delegatorId = next.delegateId;
    chain.push(delegatorId);
  }

  return chain;
}

export async function buildWorkflowAssignmentInTransaction(
  tx: Prisma.TransactionClient,
  input: WorkflowAssignmentInput,
): Promise<WorkflowAssignmentResult> {
  await lockPolicyReadsShared(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
  const policy = await ensureWorkflowPolicyInTransaction(tx, input.type);
  const requestedAt = input.requestedAt ?? new Date();
  const approver = await resolveBaseApprover(input, tx);
  const submittedAt = new Date(requestedAt);
  const dueAt = await workflowDueAt(
    tx,
    { requesterId: input.requesterId },
    submittedAt,
    policy.escalationDeadlineHours,
  );

  const toSubmitted = transitionWorkflow({
    workflowId: 'new',
    currentStatus: 'DRAFT',
    decision: 'SUBMIT',
    actorId: input.requesterId,
    at: toIso(requestedAt),
  });
  const toPending = transitionWorkflow({
    workflowId: 'new',
    currentStatus: toSubmitted.nextStatus,
    decision: 'SUBMIT',
    actorId: input.requesterId,
    at: toIso(requestedAt),
  });
  if (!toSubmitted.ok || !toPending.ok) {
    throw new BadRequestException('Failed to compute initial workflow transitions.');
  }

  if (!approver) {
    return {
      status: WorkflowStatus.PENDING,
      approverId: null,
      submittedAt,
      dueAt,
      escalationLevel: 0,
      delegationTrail: [],
      traversedApprovers: [],
      escalated: false,
      policy,
    };
  }

  const chain = await followSubstitutes(tx, {
    approverId: approver,
    barred: barredFrom(input),
    workflowType: input.type,
    organizationUnitId: input.requesterOrganizationUnitId,
    at: requestedAt,
    maxDepth: policy.maxDelegationDepth,
    withinHr: Boolean(input.hrOnly),
  });
  const approverId = chain.at(-1) ?? approver;

  return {
    status: WorkflowStatus.PENDING,
    approverId,
    submittedAt,
    dueAt,
    escalationLevel: 0,
    delegationTrail: appendTrail(null, approverId),
    traversedApprovers: chain,
    escalated: chain.length > 1,
    policy,
  };
}
