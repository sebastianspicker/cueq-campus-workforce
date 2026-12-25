import { OutboxStatus } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { dispatchWebhookEvent } from './webhook-dispatch-event.js';

const endpoint = (id: string) => ({ id, url: `https://${id}.example/hook`, secretRef: `v1.${id}` });

function setup({
  endpoints = [endpoint('healthy'), endpoint('broken')],
  deliveries = [] as object[],
  attempts = 0,
  unreadable = ['broken'],
} = {}) {
  const event = {
    id: 'event-1',
    eventType: 'booking.created',
    aggregateType: 'Booking',
    aggregateId: 'booking-1',
    payload: {},
    status: OutboxStatus.PENDING,
    attempts,
    createdAt: new Date('2026-08-04T08:00:00.000Z'),
  };
  const updates: Array<Record<string, unknown>> = [];
  const prisma = {
    domainEventOutbox: {
      updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { count: 1 };
      }),
    },
    webhookEndpoint: { findMany: vi.fn().mockResolvedValue(endpoints) },
    webhookDelivery: {
      findMany: vi.fn().mockResolvedValue(deliveries),
      createMany: vi.fn(),
    },
    $transaction: (run: (tx: unknown) => unknown): unknown => run(prisma),
  };
  const post = vi.fn(async (_request: { url: string }) => ({ status: 200, body: 'ok' }));
  const finalize = vi.fn();
  const appendAudit = vi.fn();
  const run = () =>
    dispatchWebhookEvent({
      prisma: prisma as never,
      auditHelper: { appendAudit } as never,
      event,
      now: new Date(),
      settings: { batchSize: 50, maxAttempts: 5, timeoutMs: 1_000, claimLeaseMs: 60_000 },
      actorId: 'admin-1',
      decrypt: (_envelope, id) => {
        if (unreadable.includes(id)) throw new Error('Webhook signing secret unavailable.');
        return 'synthetic-test-key';
      },
      post,
      renewJob: vi.fn(),
      finalize,
    });
  return { prisma, post, finalize, appendAudit, updates, run };
}

describe('webhook event dispatch', () => {
  it('delivers to the other endpoints when one signing secret cannot be read', async () => {
    const { prisma, post, updates, run } = setup();
    await expect(run()).resolves.toBe('FAILED');

    expect(post.mock.calls.map(([request]) => request.url)).toEqual([
      'https://healthy.example/hook',
    ]);
    expect(prisma.webhookDelivery.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ endpointId: 'healthy', status: 'SUCCESS', attempt: 1 }),
        expect.objectContaining({
          endpointId: 'broken',
          status: 'FAILED',
          error: 'Webhook signing configuration unavailable.',
        }),
      ],
    });
    expect(updates.at(-1)).toMatchObject({ status: 'FAILED', attempts: 1 });
  });

  it('counts an attempt when no endpoint can be signed and stops at the maximum', async () => {
    const unreadable = ['healthy', 'broken'];
    const first = setup({ unreadable });
    await expect(first.run()).resolves.toBe('CONFIGURATION_FAULT');
    expect(first.post).not.toHaveBeenCalled();
    expect(first.updates.at(-1)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      nextAttemptAt: expect.any(Date),
    });

    const last = setup({ unreadable, attempts: 4 });
    await last.run();
    expect(last.updates.at(-1)).toMatchObject({ attempts: 5, nextAttemptAt: null });
    expect(last.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ after: expect.objectContaining({ rescheduled: false }) }),
      expect.anything(),
    );
  });

  it('skips endpoints that have the event and continues their attempt numbers', async () => {
    const { prisma, post, run } = setup({
      unreadable: [],
      deliveries: [
        { endpointId: 'healthy', status: 'SUCCESS', attempt: 1 },
        { endpointId: 'broken', status: 'FAILED', attempt: 5 },
      ],
    });
    await expect(run()).resolves.toBe('DELIVERED');
    expect(post).toHaveBeenCalledTimes(1);
    expect(prisma.webhookDelivery.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ endpointId: 'broken', attempt: 6 })],
    });
  });

  it('asks for active endpoints that existed when the event happened, and skips without any', async () => {
    const { prisma, updates, finalize, run } = setup({ endpoints: [] });
    await expect(run()).resolves.toBe('SKIPPED');
    expect(prisma.webhookEndpoint.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          subscribedEvents: { has: 'booking.created' },
          createdAt: { lte: new Date('2026-08-04T08:00:00.000Z') },
        },
      }),
    );
    expect(finalize).toHaveBeenCalledWith(prisma, 'SKIPPED');
    expect(updates.at(-1)).toMatchObject({ status: 'SKIPPED' });
  });

  it('does nothing while another worker holds the event', async () => {
    const { prisma, post, finalize, run } = setup();
    prisma.domainEventOutbox.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(run()).resolves.toBe('UNCLAIMED');
    expect(post).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
  });
});
