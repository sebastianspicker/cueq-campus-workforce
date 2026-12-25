import { ForbiddenException } from '@nestjs/common';
import type { WorkflowType } from '@cueq/database';
import {
  CreateWorkflowDelegationRuleSchema,
  UpdateWorkflowDelegationRuleSchema,
  WorkflowPolicyUpsertSchema,
  WorkflowTypeSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { assertHrLikeRole } from '../people/public.js';
import { delegationOwner } from './workflow-action-visibility.js';
import type { WorkflowDomainCollaborators } from './workflow-domain-queries.js';

/** A rule someone keeps for themselves stays theirs and within their unit. */
function assertOwnRule(
  ownerId: string,
  organizationUnitId: string,
  rule: { delegatorId?: string; organizationUnitId?: string | null },
) {
  if (
    (rule.delegatorId && rule.delegatorId !== ownerId) ||
    (rule.organizationUnitId && rule.organizationUnitId !== organizationUnitId)
  ) {
    throw new ForbiddenException(
      'You can only name substitutes for your own requests in your own unit. Ask HR for anything else.',
    );
  }
}

export async function upsertWorkflowPolicySubmission(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  type: string,
  payload: unknown,
): Promise<unknown> {
  const { personHelper, workflowRuntimeService: runtime } = collaborators;
  assertHrLikeRole(user);
  const actor = await personHelper.personForUser(user);
  const parsedType = parseRequest(WorkflowTypeSchema, type);
  const parsedPayload = parseRequest(WorkflowPolicyUpsertSchema, payload);
  return runtime.upsertPolicy(parsedType as WorkflowType, parsedPayload, actor.id);
}

export async function createWorkflowDelegationSubmission(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  payload: unknown,
): Promise<unknown> {
  const { personHelper, workflowRuntimeService: runtime } = collaborators;
  const actor = await personHelper.personForUser(user);
  const parsed = parseRequest(CreateWorkflowDelegationRuleSchema, payload);
  const ownerId = delegationOwner(user, actor.id);
  if (ownerId) assertOwnRule(ownerId, actor.organizationUnitId, parsed);
  return runtime.createDelegation(actor.id, {
    delegatorId: parsed.delegatorId,
    delegateId: parsed.delegateId,
    workflowType: parsed.workflowType as WorkflowType | undefined,
    organizationUnitId: parsed.organizationUnitId,
    activeFrom: parsed.activeFrom,
    activeTo: parsed.activeTo,
    isActive: parsed.isActive,
    priority: parsed.priority,
  });
}

export async function updateWorkflowDelegationSubmission(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  id: string,
  payload: unknown,
): Promise<unknown> {
  const { personHelper, workflowRuntimeService: runtime } = collaborators;
  const actor = await personHelper.personForUser(user);
  const parsed = parseRequest(UpdateWorkflowDelegationRuleSchema, payload);
  const ownerId = delegationOwner(user, actor.id);
  if (ownerId) assertOwnRule(ownerId, actor.organizationUnitId, parsed);
  const changes = {
    delegateId: parsed.delegateId,
    workflowType: parsed.workflowType as WorkflowType | null | undefined,
    organizationUnitId: parsed.organizationUnitId,
    activeFrom: parsed.activeFrom,
    activeTo: parsed.activeTo,
    isActive: parsed.isActive,
    priority: parsed.priority,
  };
  return runtime.updateDelegation(actor.id, id, changes, ownerId);
}

export async function deleteWorkflowDelegationSubmission(
  collaborators: WorkflowDomainCollaborators,
  user: AuthenticatedIdentity,
  id: string,
): Promise<unknown> {
  const { personHelper, workflowRuntimeService: runtime } = collaborators;
  const actor = await personHelper.personForUser(user);
  await runtime.deleteDelegation(actor.id, id, delegationOwner(user, actor.id));
  return { deleted: true, id };
}
