/** Defines pure workflow action and visibility policy shared by the runtime façade. */
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  Role,
  WorkflowStatus,
  WorkflowType,
  type Prisma,
  type WorkflowInstance,
} from '@cueq/database';
import type { WorkflowAction, WorkflowDecisionCommand } from '@cueq/contracts';
import { isRoleAllowedForType } from '../../application/authorization/request-standing.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import type { WorkflowActor } from './workflow-contracts.js';
import { isWorkflowFinal } from './workflow-state.js';

/** Normalizes legacy decision payloads to the action used by the workflow state machine. */
export function normalizeWorkflowAction(command: WorkflowDecisionCommand): WorkflowAction {
  if (command.action) {
    return command.action;
  }
  if (command.decision === 'APPROVED') {
    return 'APPROVE';
  }
  if (command.decision === 'REJECTED') {
    return 'REJECT';
  }
  throw new BadRequestException('action or decision is required.');
}

/** The people a request is about. HR or a planner may file it, so the requester is not enough. */
export function affectedPersonIds(
  workflow: Pick<WorkflowInstance, 'type' | 'subjectPersonId' | 'requestPayload'>,
): string[] {
  const takesOver =
    workflow.type === WorkflowType.SHIFT_SWAP
      ? (workflow.requestPayload as { toPersonId?: string } | null)?.toPersonId
      : undefined;
  return [workflow.subjectPersonId, takesOver].filter((id): id is string => Boolean(id));
}

/** Someone who held the request before it was handed on. */
function isFormerApprover(workflow: WorkflowInstance, actorId: string): boolean {
  return (
    workflow.approverId !== actorId &&
    Array.isArray(workflow.delegationTrail) &&
    workflow.delegationTrail.includes(actorId)
  );
}

/**
 * HR and ADMIN may take over what is escalated, has no approver, or is with HR anyway, so that
 * nobody's absence leaves it stuck. Everything else stays with its approver until it escalates.
 */
export function mayTakeOver(
  workflow: Pick<WorkflowInstance, 'status' | 'approverId'>,
  actor: WorkflowActor,
  approverRole: Role | null,
): boolean {
  return (
    HR_LIKE_ROLES.has(actor.role) &&
    (workflow.status === WorkflowStatus.ESCALATED ||
      !workflow.approverId ||
      (approverRole !== null && HR_LIKE_ROLES.has(approverRole)))
  );
}

/** The same rule for a single request; the approver's role is read only if it matters. */
export async function loadTakeOver(
  db: Pick<Prisma.TransactionClient, 'person'>,
  workflow: Pick<WorkflowInstance, 'status' | 'approverId'>,
  actor: WorkflowActor,
): Promise<boolean> {
  if (mayTakeOver(workflow, actor, null)) return true;
  if (!HR_LIKE_ROLES.has(actor.role) || !workflow.approverId) return false;
  const approver = await db.person.findUnique({
    where: { id: workflow.approverId },
    select: { role: true },
  });
  return mayTakeOver(workflow, actor, approver?.role ?? null);
}

/**
 * Whose substitute rules an actor may manage: everyone's (undefined) for HR and ADMIN, their own for
 * leads and planners.
 */
export function delegationOwner(user: { role: Role }, personId: string): string | undefined {
  if (HR_LIKE_ROLES.has(user.role)) return undefined;
  if (user.role === Role.TEAM_LEAD || user.role === Role.SHIFT_PLANNER) return personId;
  throw new ForbiddenException('Only leads, planners, HR and administrators name substitutes.');
}

/** What gives an actor a say besides holding the request in an approver role. */
export type WorkflowStanding = {
  /** HR may take the request over. */
  takeOver: boolean;
  /** The named supervisor of the appointment, who needs no approver role. */
  supervises: boolean;
  /** Held the request until it escalated, and could decide it if they still did. */
  stillDecides: boolean;
};

/** Returns the actions an actor may take without mutating workflow state. */
export function availableWorkflowActions(
  workflow: WorkflowInstance,
  actor: WorkflowActor,
  { takeOver, supervises, stillDecides }: WorkflowStanding,
): WorkflowAction[] {
  if (isWorkflowFinal(workflow.status)) {
    return [];
  }

  const actions = new Set<WorkflowAction>();
  const isRequester = workflow.requesterId === actor.id;
  const holds = workflow.approverId === actor.id || takeOver;
  const hasRole = isRoleAllowedForType(actor.role, workflow.type);
  const mayApprove =
    !isRequester &&
    !affectedPersonIds(workflow).includes(actor.id) &&
    ((holds && (hasRole || supervises)) || stillDecides);
  const isPending =
    workflow.status === WorkflowStatus.PENDING || workflow.status === WorkflowStatus.ESCALATED;

  if (isRequester) actions.add('CANCEL');
  if (mayApprove && isPending) {
    actions.add('APPROVE');
    actions.add('REJECT');
    // Handing on needs the role and the request itself.
    if (holds && hasRole) actions.add('DELEGATE');
  }

  return [...actions];
}

/** Determines whether private workflow reasons may be exposed to an actor. */
export function mayViewWorkflowReason(
  workflow: WorkflowInstance,
  actor: WorkflowActor,
  { stillDecides }: Pick<WorkflowStanding, 'stillDecides'>,
): boolean {
  return (
    stillDecides ||
    workflow.requesterId === actor.id ||
    workflow.subjectPersonId === actor.id ||
    workflow.approverId === actor.id ||
    actor.role === Role.HR ||
    actor.role === Role.ADMIN
  );
}

function mayAccessWorkflow(workflow: WorkflowInstance, actor: WorkflowActor): boolean {
  return (
    workflow.requesterId === actor.id ||
    workflow.subjectPersonId === actor.id ||
    workflow.approverId === actor.id ||
    isFormerApprover(workflow, actor.id) ||
    HR_LIKE_ROLES.has(actor.role)
  );
}

/** Enforces the workflow visibility boundary used by detail views. */
export function ensureMayAccessWorkflow(workflow: WorkflowInstance, actor: WorkflowActor): void {
  if (!mayAccessWorkflow(workflow, actor)) {
    throw new ForbiddenException('Workflow is not visible to this actor.');
  }
}

/** Refuses an action; someone whose screen is merely out of date gets a 409 that says so. */
export function assertActionAvailable(
  workflow: WorkflowInstance,
  actor: WorkflowActor,
  action: WorkflowAction,
  standing: WorkflowStanding,
): void {
  if (availableWorkflowActions(workflow, actor, standing).includes(action)) return;
  if (mayAccessWorkflow(workflow, actor) && isWorkflowFinal(workflow.status)) {
    throw new ConflictException({
      code: 'WORKFLOW_ALREADY_DECIDED',
      message: 'This request has already been decided or withdrawn. Reload your list.',
    });
  }
  if (isFormerApprover(workflow, actor.id)) {
    throw new ConflictException({
      code: 'WORKFLOW_HANDED_OVER',
      message: 'This request has been handed to someone else. Reload your list.',
    });
  }
  throw new ForbiddenException('Action is not allowed for this actor and workflow state.');
}

/** Computes an overdue flag from an explicit clock. */
export function isWorkflowOverdue(workflow: WorkflowInstance, now: Date): boolean {
  return Boolean(
    workflow.dueAt &&
    (workflow.status === WorkflowStatus.PENDING || workflow.status === WorkflowStatus.ESCALATED) &&
    workflow.dueAt.getTime() <= now.getTime(),
  );
}
