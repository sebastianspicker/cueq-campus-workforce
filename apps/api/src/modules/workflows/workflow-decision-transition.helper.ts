/** Runs one workflow decision entirely through explicitly supplied dependencies. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma, WorkflowInstance } from '@cueq/database';
import { transitionWorkflow, type WorkflowDecision } from '@cueq/domain';
import type { WorkflowAction, WorkflowDecisionCommand } from '@cueq/contracts';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import {
  requestDecided,
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import type { WorkflowDelegationCrudHelper } from './workflow-delegation-crud.helper.js';
import type { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { WorkflowActor, WorkflowDecisionResult } from './workflow-contracts.js';
import { appendTrail } from './workflow-persistence-normalization.js';
import { getActiveWorkflowPolicy } from './workflow-assignment-policy.js';
import { DEFAULT_POLICIES } from './workflow-routing-policy.js';
import { loadStanding } from './workflow-standing.js';
import { validatePostCloseSelfApproval } from './workflow-effect-validation.js';
import { toIso, workflowDueAt } from './workflow-time.js';
import {
  affectedPersonIds,
  assertActionAvailable,
  normalizeWorkflowAction,
} from './workflow-action-visibility.js';

type WorkflowDecisionDatabase = PrismaService | Prisma.TransactionClient;
type DecisionRouting = {
  nextApproverId: string | null;
  delegationTrail: string[];
  /** Set only when the deadline moves. */
  dueAt?: Date;
};
type SuccessfulTransition = Extract<ReturnType<typeof transitionWorkflow>, { ok: true }>;

export interface WorkflowDecisionDependencies {
  prisma: PrismaService;
  auditHelper: Pick<AuditHelper, 'appendAudit'>;
  delegationCrud: Pick<WorkflowDelegationCrudHelper, 'validateInlineDelegation'>;
  lockPersonWrites: typeof lockPersonWrites;
  notifications: InboxNotificationsPort;
}

export interface WorkflowDecisionTransitionInput {
  actor: WorkflowActor;
  command: WorkflowDecisionCommand;
  tx?: Prisma.TransactionClient;
}

/**
 * Preserves the decision transaction order: fetch, authorization, state transition, routing,
 * compare-and-swap, re-fetch, then audit. The caller supplies a transaction when one exists.
 */
export async function transitionWorkflowDecision(
  dependencies: WorkflowDecisionDependencies,
  { actor, command, tx }: WorkflowDecisionTransitionInput,
): Promise<WorkflowDecisionResult> {
  const db = tx ?? dependencies.prisma;
  const action = normalizeWorkflowAction(command);
  const workflow = await db.workflowInstance.findUnique({ where: { id: command.workflowId } });
  if (!workflow) {
    throw new NotFoundException('Workflow not found.');
  }

  assertActionAvailable(workflow, actor, action, await loadStanding(db, workflow, actor));
  if (action === 'APPROVE') {
    validatePostCloseSelfApproval(actor.id, workflow);
  }
  const transition = createDecisionTransition(actor, workflow, action, command.reason);
  const routing = await resolveDecisionRouting(dependencies, actor, workflow, action, command, tx);
  const updated = await persistDecision(db, workflow, action, command, transition, routing);
  await appendDecisionAudit(
    dependencies,
    actor.id,
    action,
    workflow,
    updated,
    command.reason,
    db,
    routing.dueAt,
  );
  await dependencies.notifications.append(
    db as Prisma.TransactionClient,
    notificationsFor(actor.id, action, updated),
  );

  return { action, previous: workflow, updated };
}

/** Tells the next approver, or those concerned about an approval or rejection. */
function notificationsFor(actorId: string, action: WorkflowAction, updated: WorkflowInstance) {
  if (action === 'DELEGATE') return requestWaiting(updated);
  if (action === 'CANCEL') return [];
  const concerned = [updated.requesterId, ...affectedPersonIds(updated)];
  // The colleague of a swap may not open the request, so their notice leads to their shifts.
  const colleague = affectedPersonIds(updated).find(
    (id) => id !== updated.requesterId && id !== updated.subjectPersonId,
  );
  return requestDecided(
    updated.id,
    action,
    concerned.filter((id) => id !== actorId),
    colleague,
  );
}

function createDecisionTransition(
  actor: WorkflowActor,
  workflow: WorkflowInstance,
  action: WorkflowAction,
  reason?: string,
): SuccessfulTransition {
  const transition = transitionWorkflow({
    workflowId: workflow.id,
    currentStatus: workflow.status,
    decision: action as WorkflowDecision,
    actorId: actor.id,
    reason,
    at: toIso(new Date()),
  });
  if (!transition.ok) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: transition.violations.map((violation) => violation.message).join('; '),
      details: transition.violations,
    });
  }
  return transition;
}

async function resolveDecisionRouting(
  dependencies: WorkflowDecisionDependencies,
  actor: WorkflowActor,
  workflow: WorkflowInstance,
  action: WorkflowAction,
  command: WorkflowDecisionCommand,
  tx?: Prisma.TransactionClient,
): Promise<DecisionRouting> {
  if (action !== 'DELEGATE') {
    // Who decides is the approver from then on, also after taking the request over.
    const nextApproverId = action === 'CANCEL' ? workflow.approverId : actor.id;
    const held = appendTrail(workflow.delegationTrail, workflow.approverId);
    return { nextApproverId, delegationTrail: appendTrail(held, nextApproverId) };
  }
  if (!command.delegateToId) {
    throw new BadRequestException('delegateToId is required for DELEGATE.');
  }
  const dueAt = await delegationDeadline(tx ?? dependencies.prisma, workflow);
  if (tx) {
    await dependencies.lockPersonWrites(tx, [command.delegateToId]);
  }
  await dependencies.delegationCrud.validateInlineDelegation(
    {
      delegateToId: command.delegateToId,
      actorId: actor.id,
      actorRole: actor.role,
      actorOrganizationUnitId: actor.organizationUnitId,
      requesterId: workflow.requesterId,
      affectedPersonIds: affectedPersonIds(workflow),
      workflowType: workflow.type,
    },
    tx,
  );
  return {
    nextApproverId: command.delegateToId,
    delegationTrail: appendTrail(workflow.delegationTrail, command.delegateToId),
    dueAt,
  };
}

/**
 * Limits hand-overs to the depth of the policy; escalations and take-overs do not count. The first
 * deputy gets a whole deadline, so that the request is not taken from them at once.
 */
async function delegationDeadline(
  db: WorkflowDecisionDatabase,
  workflow: WorkflowInstance,
): Promise<Date | undefined> {
  const policy = await getActiveWorkflowPolicy(db, workflow.type);
  const defaults = DEFAULT_POLICIES[workflow.type];
  const maxDepth = policy?.maxDelegationDepth ?? defaults.maxDelegationDepth;
  const earlier = await db.auditEntry.count({
    where: {
      entityType: 'WorkflowInstance',
      entityId: workflow.id,
      action: 'WORKFLOW_DELEGATED',
    },
  });
  if (earlier >= maxDepth) {
    throw new BadRequestException(
      `Delegation depth limit of ${maxDepth} reached for workflow type ${workflow.type}.`,
    );
  }
  if (earlier > 0) return undefined;
  const hours = policy?.escalationDeadlineHours ?? defaults.escalationDeadlineHours;
  return workflowDueAt(db, workflow, new Date(), hours);
}

async function persistDecision(
  db: WorkflowDecisionDatabase,
  workflow: WorkflowInstance,
  action: WorkflowAction,
  command: WorkflowDecisionCommand,
  transition: SuccessfulTransition,
  routing: DecisionRouting,
): Promise<WorkflowInstance> {
  const isDecision = ['APPROVE', 'REJECT', 'CANCEL'].includes(action);
  const updatedCount = await db.workflowInstance.updateMany({
    where: {
      id: workflow.id,
      status: workflow.status,
      approverId: workflow.approverId,
      delegationTrail: { equals: workflow.delegationTrail ?? undefined },
    },
    data: {
      status: transition.nextStatus,
      approverId: routing.nextApproverId,
      delegationTrail: routing.delegationTrail,
      dueAt: routing.dueAt,
      // Why a request was handed on may be private; it stays in the audit entry only.
      decisionReason: isDecision ? (command.reason ?? null) : workflow.decisionReason,
      decidedAt: isDecision ? new Date(transition.decidedAt) : workflow.decidedAt,
    },
  });
  if (updatedCount.count === 0) {
    throw new ConflictException({
      code: 'WORKFLOW_DECISION_IN_PROGRESS',
      message: 'This workflow changed while the decision was being processed.',
      retryable: true,
    });
  }
  return db.workflowInstance.findUniqueOrThrow({ where: { id: workflow.id } });
}

async function appendDecisionAudit(
  dependencies: WorkflowDecisionDependencies,
  actorId: string,
  action: WorkflowAction,
  workflow: WorkflowInstance,
  updated: WorkflowInstance,
  reason: string | undefined,
  db: WorkflowDecisionDatabase,
  dueAt: Date | undefined,
): Promise<void> {
  const auditAction =
    action === 'DELEGATE'
      ? 'WORKFLOW_DELEGATED'
      : action === 'CANCEL'
        ? 'WORKFLOW_CANCELLED'
        : 'WORKFLOW_DECIDED';
  await dependencies.auditHelper.appendAudit(
    {
      actorId,
      action: auditAction,
      entityType: 'WorkflowInstance',
      entityId: workflow.id,
      before: {
        status: workflow.status,
        approverId: workflow.approverId,
        ...(dueAt && { dueAt: workflow.dueAt?.toISOString() ?? null }),
      },
      after: {
        status: updated.status,
        approverId: updated.approverId,
        ...(dueAt && { dueAt: dueAt.toISOString() }),
      },
      reason,
    },
    db,
  );
}
