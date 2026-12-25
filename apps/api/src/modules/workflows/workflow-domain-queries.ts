import { ForbiddenException } from '@nestjs/common';
import type { WorkflowType } from '@cueq/database';
import {
  WorkflowDelegationCandidateQuerySchema,
  WorkflowInboxQuerySchema,
  WorkflowTypeSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { assertHrLikeRole, type AssignmentHelper, type PersonHelper } from '../people/public.js';
import type { WorkflowRuntimeService } from './workflow-runtime.service.js';
import { delegationOwner } from './workflow-action-visibility.js';

export type WorkflowDomainCollaborators = {
  personHelper: PersonHelper;
  assignmentHelper: AssignmentHelper;
  workflowRuntimeService: WorkflowRuntimeService;
};

export async function workflowInboxQuery(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  query?: unknown,
): Promise<unknown> {
  const { personHelper, assignmentHelper, workflowRuntimeService: runtime } = collaborators;
  const person = await personHelper.personForUser(user);
  const parsed = parseRequest(WorkflowInboxQuerySchema, query);
  const actorAssignment = await assignmentHelper.resolveInterval(
    person.id,
    new Date(),
    undefined,
    parsed.actorAssignmentId,
  );
  return runtime.listInbox(
    { id: person.id, role: user.role, organizationUnitId: actorAssignment.organizationUnitId },
    parsed,
  );
}

export async function workflowDetailQuery(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  workflowId: string,
  actorAssignmentId?: string,
): Promise<unknown> {
  const { personHelper, assignmentHelper, workflowRuntimeService: runtime } = collaborators;
  const person = await personHelper.personForUser(user);
  const actorAssignment = await assignmentHelper.resolveInterval(
    person.id,
    new Date(),
    undefined,
    actorAssignmentId,
  );
  return runtime.getDetail(
    { id: person.id, role: user.role, organizationUnitId: actorAssignment.organizationUnitId },
    workflowId,
  );
}

export function listWorkflowPoliciesQuery(
  { workflowRuntimeService: runtime }: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
): Promise<unknown> {
  assertHrLikeRole(user);
  return runtime.listPolicies();
}

export function workflowPolicyQuery(
  { workflowRuntimeService: runtime }: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  type: string,
): Promise<unknown> {
  assertHrLikeRole(user);
  return runtime.getPolicy(parseRequest(WorkflowTypeSchema, type) as WorkflowType);
}

export function workflowPolicyHistoryQuery(
  { workflowRuntimeService: runtime }: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  type: string,
): Promise<unknown> {
  assertHrLikeRole(user);
  return runtime.listPolicyHistory(parseRequest(WorkflowTypeSchema, type) as WorkflowType);
}

export async function workflowDelegationsQuery(
  { personHelper, workflowRuntimeService: runtime }: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  query: { delegatorId?: string; workflowType?: string },
): Promise<unknown> {
  const person = await personHelper.personForUser(user);
  const ownerId = delegationOwner(user, person.id);
  if (ownerId && query.delegatorId && query.delegatorId !== ownerId) {
    throw new ForbiddenException('You can only list your own substitutes.');
  }
  const workflowType = query.workflowType
    ? (parseRequest(WorkflowTypeSchema, query.workflowType) as WorkflowType)
    : undefined;
  return runtime.listDelegations({ delegatorId: ownerId ?? query.delegatorId, workflowType });
}

export async function delegationCandidatesQuery(
  { personHelper, workflowRuntimeService: runtime }: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  query: unknown,
): Promise<unknown> {
  const person = await personHelper.personForUser(user);
  const ownerId = delegationOwner(user, person.id);
  const parsed = parseRequest(WorkflowDelegationCandidateQuerySchema, query);
  if (ownerId && parsed.delegatorId !== ownerId) {
    throw new ForbiddenException('You can only name substitutes for your own requests.');
  }
  return runtime.listDelegationCandidates({
    delegatorId: parsed.delegatorId,
    workflowType: parsed.workflowType as WorkflowType | undefined,
  });
}
