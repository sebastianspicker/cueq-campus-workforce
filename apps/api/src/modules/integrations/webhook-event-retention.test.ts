import { expect, it, vi } from 'vitest';
import { purgeFinishedWebhookEvents } from './webhook-event-retention.js';

it('deletes finished events with their deliveries in batches, never waiting or failed ones', async () => {
  const pages = [1_000, 3].map((size, page) =>
    Array.from({ length: size }, (_, index) => ({ id: `event-${page}-${index}` })),
  );
  const domainEventOutbox = {
    findMany: vi.fn(async (_args: object) => pages.shift() ?? []),
    deleteMany: vi.fn(),
  };
  const webhookDelivery = { deleteMany: vi.fn() };
  const webhookDispatchJobItem = { deleteMany: vi.fn() };
  const prisma = {
    domainEventOutbox,
    webhookDelivery,
    webhookDispatchJobItem,
    webhookDispatchJob: { deleteMany: vi.fn() },
    $transaction: vi.fn(async (operations: unknown[]) => operations),
  };

  await expect(purgeFinishedWebhookEvents(prisma as never, 86_400_000)).resolves.toBe(1_003);

  expect(domainEventOutbox.findMany).toHaveBeenCalledTimes(2);
  expect(domainEventOutbox.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: {
        status: { in: ['DELIVERED', 'SKIPPED'] },
        processedAt: { lt: expect.any(Date) },
        dispatchItems: { none: { job: { activeKey: { not: null } } } },
      },
    }),
  );
  const last = { in: ['event-1-0', 'event-1-1', 'event-1-2'] };
  expect(webhookDelivery.deleteMany).toHaveBeenLastCalledWith({ where: { outboxEventId: last } });
  expect(webhookDispatchJobItem.deleteMany).toHaveBeenLastCalledWith({ where: { eventId: last } });
  expect(domainEventOutbox.deleteMany).toHaveBeenLastCalledWith({ where: { id: last } });
});
