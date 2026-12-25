import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { listOutboxEvents } from './webhook-dispatch-queries.js';

const user = { subject: 's', email: 'a@example.test', role: Role.HR, claims: {} };
const event = (id: string, deliveries: object[]) => ({
  id,
  eventType: 'booking.created',
  aggregateType: 'Booking',
  aggregateId: id,
  payload: {},
  status: 'FAILED',
  attempts: 5,
  nextAttemptAt: null,
  lastError: 'HTTP 500',
  processedAt: null,
  createdAt: new Date('2026-03-09T10:00:00.000Z'),
  deliveries,
});

describe('outbox events', () => {
  it('names the webhook of the newest failed delivery with each event', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([
        event('a', [{ error: 'timeout', endpoint: { name: 'Payroll' } }]),
        event('b', []),
      ]);

    const events = await listOutboxEvents({ domainEventOutbox: { findMany } } as never, user, {});

    expect(events).toMatchObject([
      { id: 'a', lastFailure: { endpointName: 'Payroll', error: 'timeout' } },
      { id: 'b', lastFailure: null },
    ]);
    expect(findMany.mock.calls[0]?.[0].include.deliveries).toMatchObject({
      where: { status: 'FAILED' },
      take: 1,
    });
  });
});
