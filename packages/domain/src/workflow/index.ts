/** Implements the pure workflow state machine and validates allowed approval transitions. */
import { toIso } from '../calendar/instant.js';
import { toViolation } from '../rule-outcomes/violation.js';
import type { RuleViolation } from '../types.js';
import type { CoreWorkflowTransitionContract } from '../generated/schema-contracts.js';

export type WorkflowStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'PENDING'
  | 'ESCALATED'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export type WorkflowDecision = 'SUBMIT' | 'APPROVE' | 'REJECT' | 'ESCALATE' | 'DELEGATE' | 'CANCEL';

export type TransitionWorkflowInput = CoreWorkflowTransitionContract['input'] & {
  currentStatus: WorkflowStatus;
  decision: WorkflowDecision;
  at?: string;
};

type TransitionWorkflowResultBase = Omit<
  CoreWorkflowTransitionContract['output'],
  'ok' | 'violations'
> & {
  nextStatus: WorkflowStatus;
  violations: RuleViolation[];
};

export type TransitionWorkflowResult =
  | (TransitionWorkflowResultBase & { ok: true })
  | (TransitionWorkflowResultBase & { ok: false });

const ALLOWED_DECISIONS: Record<WorkflowStatus, WorkflowDecision[]> = {
  DRAFT: ['SUBMIT', 'CANCEL'],
  SUBMITTED: ['SUBMIT', 'DELEGATE', 'CANCEL'],
  PENDING: ['APPROVE', 'REJECT', 'ESCALATE', 'DELEGATE', 'CANCEL'],
  ESCALATED: ['APPROVE', 'REJECT', 'ESCALATE', 'DELEGATE', 'CANCEL'],
  APPROVED: [],
  REJECTED: [],
  CANCELLED: [],
};

function resolveNextStatus(
  currentStatus: WorkflowStatus,
  decision: WorkflowDecision,
): WorkflowStatus {
  if (decision === 'DELEGATE') {
    return currentStatus;
  }

  if (decision === 'SUBMIT') {
    if (currentStatus === 'DRAFT') {
      return 'SUBMITTED';
    }

    if (currentStatus === 'SUBMITTED') {
      return 'PENDING';
    }
  }

  if (decision === 'ESCALATE' && (currentStatus === 'PENDING' || currentStatus === 'ESCALATED')) {
    return 'ESCALATED';
  }

  if (decision === 'APPROVE') {
    return 'APPROVED';
  }

  if (decision === 'REJECT') {
    return 'REJECTED';
  }

  if (decision === 'CANCEL') {
    return 'CANCELLED';
  }

  return currentStatus;
}

/**
 * Approval workflow state machine: DRAFT → SUBMITTED → PENDING → APPROVED/REJECTED.
 *
 * Validates the requested decision against the allowed transitions for the
 * current status. Supports DELEGATE (keeps status), ESCALATE (PENDING/ESCALATED → ESCALATED),
 * and CANCEL from any non-terminal state. Returns ok=false with violations
 * when a transition is not permitted.
 */
export function transitionWorkflow(input: TransitionWorkflowInput): TransitionWorkflowResult {
  const nextStatus = resolveNextStatus(input.currentStatus, input.decision);
  const allowed = ALLOWED_DECISIONS[input.currentStatus];

  if (
    !allowed.includes(input.decision) ||
    (nextStatus === input.currentStatus &&
      input.decision !== 'DELEGATE' &&
      input.decision !== 'ESCALATE')
  ) {
    return {
      ok: false,
      nextStatus: input.currentStatus,
      decidedAt: input.at ?? toIso(),
      violations: [
        toViolation({
          code: 'INVALID_TRANSITION',
          message: `Decision ${input.decision} from ${input.currentStatus} is not allowed.`,
          context: {
            workflowId: input.workflowId,
            actorId: input.actorId,
            reason: input.reason,
          },
        }),
      ],
    };
  }

  return {
    ok: true,
    nextStatus,
    decidedAt: input.at ?? toIso(),
    violations: [],
  };
}
