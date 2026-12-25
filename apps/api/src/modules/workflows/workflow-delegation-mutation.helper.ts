/** Performs workflow-delegation mutations inside a caller-owned transaction. */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma, WorkflowDelegationRule, WorkflowType } from '@cueq/database';
import type { AuditHelper } from '../audit/public.js';
import {
  lockPersonWrites,
  lockPolicyWritesExclusive,
} from '../../platform/transactions/transaction-lock.helper.js';
import { WORKFLOW_ROUTING_LOCK_SCOPE } from './workflow-assignment.helper.js';
import { ensureValidDelegationTarget } from './workflow-delegation-validation.helper.js';

type DelegationAudit = Pick<AuditHelper, 'appendAudit'>;

export type CreateDelegationPayload = {
  delegatorId: string;
  delegateId: string;
  workflowType?: WorkflowType;
  organizationUnitId?: string;
  activeFrom: string;
  activeTo?: string;
  isActive?: boolean;
  priority?: number;
};

export type UpdateDelegationPayload = {
  delegateId?: string;
  workflowType?: WorkflowType | null;
  organizationUnitId?: string | null;
  activeFrom?: string;
  activeTo?: string | null;
  isActive?: boolean;
  priority?: number;
};

/** Everything that says who could approve what, and when. */
function auditSnapshot(rule: WorkflowDelegationRule) {
  return {
    delegatorId: rule.delegatorId,
    delegateId: rule.delegateId,
    workflowType: rule.workflowType,
    organizationUnitId: rule.organizationUnitId,
    activeFrom: rule.activeFrom.toISOString(),
    activeTo: rule.activeTo?.toISOString() ?? null,
    isActive: rule.isActive,
    priority: rule.priority,
  };
}

export async function createWorkflowDelegationInTransaction(
  tx: Prisma.TransactionClient,
  auditHelper: DelegationAudit,
  actorId: string,
  payload: CreateDelegationPayload,
) {
  await lockPolicyWritesExclusive(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
  await lockPersonWrites(tx, [payload.delegatorId, payload.delegateId]);
  await ensureValidDelegationTarget(
    {
      delegatorId: payload.delegatorId,
      delegateId: payload.delegateId,
      workflowType: payload.workflowType ?? null,
      organizationUnitId: payload.organizationUnitId ?? null,
    },
    tx,
  );

  const created = await tx.workflowDelegationRule.create({
    data: {
      delegatorId: payload.delegatorId,
      delegateId: payload.delegateId,
      workflowType: payload.workflowType ?? null,
      organizationUnitId: payload.organizationUnitId ?? null,
      activeFrom: new Date(payload.activeFrom),
      activeTo: payload.activeTo ? new Date(payload.activeTo) : null,
      isActive: payload.isActive ?? true,
      priority: payload.priority ?? 0,
      createdById: actorId,
    },
  });

  await auditHelper.appendAudit(
    {
      actorId,
      action: 'WORKFLOW_DELEGATION_CREATED',
      entityType: 'WorkflowDelegationRule',
      entityId: created.id,
      after: auditSnapshot(created),
    },
    tx,
  );

  return created;
}

/** Taking a right away needs no check of the substitute, who may have left in the meantime. */
function onlyEndsSooner(rule: WorkflowDelegationRule, payload: UpdateDelegationPayload) {
  const { activeTo, isActive, ...rest } = payload;
  if (Object.values(rest).some((value) => value !== undefined)) return false;
  if (activeTo === undefined) return isActive === false;
  const sooner =
    activeTo !== null &&
    (!rule.activeTo || new Date(activeTo).getTime() <= rule.activeTo.getTime());
  return sooner && (isActive === undefined || !isActive || rule.isActive);
}

export async function updateWorkflowDelegationInTransaction(
  tx: Prisma.TransactionClient,
  auditHelper: DelegationAudit,
  actorId: string,
  id: string,
  payload: UpdateDelegationPayload,
  ownerId?: string,
) {
  await lockPolicyWritesExclusive(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
  const currentAtWrite = await getDelegationForMutation(tx, id, ownerId);

  const nextDelegateId = payload.delegateId ?? currentAtWrite.delegateId;
  await lockPersonWrites(tx, [currentAtWrite.delegatorId, nextDelegateId]);

  const nextActiveFrom = payload.activeFrom
    ? new Date(payload.activeFrom)
    : currentAtWrite.activeFrom;
  const nextActiveTo =
    payload.activeTo === null
      ? null
      : payload.activeTo
        ? new Date(payload.activeTo)
        : currentAtWrite.activeTo;
  if (nextActiveTo && nextActiveTo <= nextActiveFrom) {
    throw new BadRequestException('activeTo must be after activeFrom.');
  }

  const nextWorkflowType =
    payload.workflowType === undefined ? currentAtWrite.workflowType : payload.workflowType;
  const nextOrganizationUnitId =
    payload.organizationUnitId === undefined
      ? currentAtWrite.organizationUnitId
      : payload.organizationUnitId;
  if (!onlyEndsSooner(currentAtWrite, payload)) {
    await ensureValidDelegationTarget(
      {
        delegatorId: currentAtWrite.delegatorId,
        delegateId: nextDelegateId,
        workflowType: nextWorkflowType ?? null,
        organizationUnitId: nextOrganizationUnitId,
      },
      tx,
    );
  }

  const updated = await tx.workflowDelegationRule.update({
    where: { id },
    data: {
      delegateId: payload.delegateId,
      workflowType: payload.workflowType,
      organizationUnitId: payload.organizationUnitId,
      activeFrom: payload.activeFrom ? new Date(payload.activeFrom) : undefined,
      activeTo:
        payload.activeTo === null
          ? null
          : payload.activeTo
            ? new Date(payload.activeTo)
            : undefined,
      isActive: payload.isActive,
      priority: payload.priority,
    },
  });

  await auditHelper.appendAudit(
    {
      actorId,
      action: 'WORKFLOW_DELEGATION_UPDATED',
      entityType: 'WorkflowDelegationRule',
      entityId: updated.id,
      before: auditSnapshot(currentAtWrite),
      after: auditSnapshot(updated),
    },
    tx,
  );

  return updated;
}

export async function deleteWorkflowDelegationInTransaction(
  tx: Prisma.TransactionClient,
  auditHelper: DelegationAudit,
  actorId: string,
  id: string,
  ownerId?: string,
) {
  await lockPolicyWritesExclusive(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
  const currentAtWrite = await getDelegationForMutation(tx, id, ownerId);

  await tx.workflowDelegationRule.delete({ where: { id } });
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'WORKFLOW_DELEGATION_DELETED',
      entityType: 'WorkflowDelegationRule',
      entityId: id,
      before: auditSnapshot(currentAtWrite),
    },
    tx,
  );
}

/** With an owner, other people's rules do not exist for the caller. */
async function getDelegationForMutation(
  tx: Prisma.TransactionClient,
  id: string,
  ownerId?: string,
) {
  const delegation = await tx.workflowDelegationRule.findUnique({ where: { id } });
  if (!delegation || (ownerId && delegation.delegatorId !== ownerId)) {
    throw new NotFoundException('Delegation rule not found.');
  }

  return delegation;
}
