/** Tells rostered people that their published plan appeared or changed. */
import { randomUUID } from 'node:crypto';
import { WorkflowStatus, WorkflowType, type Prisma } from '@cueq/database';
import type {
  InboxNotificationInput,
  InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';

export async function notifyRosterPeople(
  notifications: InboxNotificationsPort,
  tx: Prisma.TransactionClient,
  rosterId: string,
  personIds: string[],
  messageCode: InboxNotificationInput['messageCode'] = 'ROSTER_CHANGED',
) {
  // Every change is news; the key only keeps one change from being reported twice.
  const dedupeKey = `roster:${randomUUID()}`;
  await notifications.append(
    tx,
    [...new Set(personIds)].map((recipientId) => ({
      recipientId,
      resourceType: 'Roster' as const,
      resourceId: rosterId,
      messageCode,
      dedupeKey,
    })),
  );
}

/** A colleague agreed to the old times of a moved shift, so their answer is asked for again. */
export async function askSwapColleaguesAgain(
  notifications: InboxNotificationsPort,
  tx: Prisma.TransactionClient,
  shift: { id: string; rosterId: string; startTime: Date; endTime: Date },
  next: { startTime: Date; endTime: Date },
) {
  const sameTimes =
    next.startTime.getTime() === shift.startTime.getTime() &&
    next.endTime.getTime() === shift.endTime.getTime();
  if (sameTimes) return;
  const swaps = await tx.workflowInstance.findMany({
    where: {
      type: WorkflowType.SHIFT_SWAP,
      entityType: 'Shift',
      entityId: shift.id,
      status: {
        in: [
          WorkflowStatus.DRAFT,
          WorkflowStatus.SUBMITTED,
          WorkflowStatus.PENDING,
          WorkflowStatus.ESCALATED,
        ],
      },
    },
    select: { requestPayload: true },
  });
  const agreed = swaps.flatMap(({ requestPayload }) => {
    const toPersonId: unknown = Reflect.get(Object(requestPayload), 'toPersonId');
    const consented = typeof Reflect.get(Object(requestPayload), 'targetConsentAt') === 'string';
    return consented && typeof toPersonId === 'string' ? [toPersonId] : [];
  });
  if (agreed.length === 0) return;
  await notifyRosterPeople(
    notifications,
    tx,
    shift.rosterId,
    agreed,
    'SHIFT_SWAP_CONSENT_REQUESTED',
  );
}
