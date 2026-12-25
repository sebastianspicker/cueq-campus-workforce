/** Feature-owned notifications are delivered inside the caller's transaction. */
import type { Prisma } from '@cueq/database';
export const INBOX_NOTIFICATIONS_PORT = Symbol('INBOX_NOTIFICATIONS_PORT');
export interface InboxNotificationInput {
  recipientId: string;
  resourceType: 'LifecycleTask' | 'PersonnelDocument' | 'Roster' | 'WorkflowInstance' | 'Absence';
  resourceId: string;
  messageCode:
    | 'TASK_ASSIGNED'
    | 'TASK_DUE'
    | 'DOCUMENT_EXPIRING'
    | 'ROSTER_PUBLISHED'
    | 'ROSTER_CHANGED'
    | 'SHIFT_SWAP_CONSENT_REQUESTED'
    | 'SHIFT_SWAP_DECLINED'
    | 'SHIFT_SWAP_APPROVED'
    | 'SHIFT_SWAP_REJECTED'
    | 'ROSTER_ABSENCE_CONFLICT'
    | 'ROSTER_REST_CONFLICT'
    | 'WORKFLOW_ASSIGNED'
    | 'WORKFLOW_APPROVED'
    | 'WORKFLOW_REJECTED'
    | 'SICKNESS_REPORTED';
  dedupeKey: string;
}
export interface InboxNotificationsPort {
  append(tx: Prisma.TransactionClient, notifications: InboxNotificationInput[]): Promise<void>;
}

/** A request waits for its approver; nothing for one that nobody holds. */
export function requestWaiting(workflow: {
  id: string;
  approverId: string | null;
  updatedAt: Date;
}): InboxNotificationInput[] {
  if (!workflow.approverId) return [];
  return [
    {
      recipientId: workflow.approverId,
      resourceType: 'WorkflowInstance',
      resourceId: workflow.id,
      messageCode: 'WORKFLOW_ASSIGNED',
      // Each hand-over is news, also one back to an earlier approver.
      dedupeKey: `request-waiting:${workflow.id}:${Number(workflow.updatedAt)}`,
    },
  ];
}

/** The outcome, without type, note or reason: the request itself shows what one may see. */
export function requestDecided(
  workflowId: string,
  action: 'APPROVE' | 'REJECT',
  recipientIds: string[],
  swapColleagueId?: string,
): InboxNotificationInput[] {
  const outcome = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  return [...new Set(recipientIds)].map((recipientId) => ({
    recipientId,
    resourceType: 'WorkflowInstance',
    resourceId: workflowId,
    messageCode: recipientId === swapColleagueId ? `SHIFT_SWAP_${outcome}` : `WORKFLOW_${outcome}`,
    dedupeKey: `request-decided:${workflowId}`,
  }));
}
