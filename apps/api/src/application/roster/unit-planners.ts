/** Who plans the rosters of a unit and hears about a plan that can no longer be kept. */
import { randomUUID } from 'node:crypto';
import { Role, type Prisma } from '@cueq/database';
import { currentPeople } from '../authorization/effective-unit.js';
import type {
  InboxNotificationInput,
  InboxNotificationsPort,
} from '../ports/inbox-notifications.port.js';

export async function notifyUnitPlanners(
  notifications: InboxNotificationsPort,
  tx: Prisma.TransactionClient,
  roster: { id: string; organizationUnitId: string },
  messageCode: InboxNotificationInput['messageCode'],
): Promise<void> {
  const planners = await currentPeople(tx, {
    roles: [Role.SHIFT_PLANNER, Role.TEAM_LEAD],
    organizationUnitId: roster.organizationUnitId,
  });
  if (planners.length === 0) return;
  // Every change is news; the key only keeps one change from being reported twice.
  const dedupeKey = `roster:${randomUUID()}`;
  await notifications.append(
    tx,
    planners.map(({ id }) => ({
      recipientId: id,
      resourceType: 'Roster' as const,
      resourceId: roster.id,
      messageCode,
      dedupeKey,
    })),
  );
}
