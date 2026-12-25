/** Removes finished outbox events once their configured retention period is over. */
import { OutboxStatus } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';

const PURGE_BATCH_SIZE = 1_000;

/** Events that still wait or have failed are kept; an administrator can put failed ones back. */
export async function purgeFinishedWebhookEvents(
  prisma: PrismaService,
  retentionMs: number,
): Promise<number> {
  const finishedBefore = new Date(Date.now() - retentionMs);
  let purged = 0;
  for (;;) {
    const events = await prisma.domainEventOutbox.findMany({
      where: {
        status: { in: [OutboxStatus.DELIVERED, OutboxStatus.SKIPPED] },
        processedAt: { lt: finishedBefore },
        // A running job still counts its items.
        dispatchItems: { none: { job: { activeKey: { not: null } } } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: PURGE_BATCH_SIZE,
      select: { id: true },
    });
    const eventIds = events.map(({ id }) => id);
    if (eventIds.length > 0) {
      await prisma.$transaction([
        prisma.webhookDelivery.deleteMany({ where: { outboxEventId: { in: eventIds } } }),
        prisma.webhookDispatchJobItem.deleteMany({ where: { eventId: { in: eventIds } } }),
        prisma.domainEventOutbox.deleteMany({ where: { id: { in: eventIds } } }),
      ]);
    }
    purged += eventIds.length;
    if (eventIds.length < PURGE_BATCH_SIZE) break;
  }
  await prisma.webhookDispatchJob.deleteMany({
    where: { activeKey: null, completedAt: { lt: finishedBefore }, items: { none: {} } },
  });
  return purged;
}
