import { describe, expect, it, vi } from 'vitest';
import { writeBookingEnd } from './booking-end.writer.js';

const startTime = new Date('2026-03-02T07:00:00.000Z');

function setup(row: { startTime: Date; endTime: Date | null } | null, endTime: Date) {
  const update = vi.fn(async ({ data }: { data: { endTime: Date } }) => ({
    id: 'booking',
    assignmentId: 'assignment',
    source: 'WEB',
    timeType: { code: 'WORK' },
    ...data,
  }));
  const appendAudit = vi.fn();
  const enqueueDomainEvent = vi.fn();
  const assertUnchanged = vi.fn();
  const order: string[] = [];
  const tx = {
    booking: {
      findUnique: async () => {
        order.push('read');
        return row;
      },
      update,
    },
    $queryRaw: async () => {
      order.push('person lock');
      return [{ acquired: true }];
    },
  };
  const run = () =>
    writeBookingEnd(tx as never, {
      actorId: 'person',
      bookingId: 'booking',
      personId: 'person',
      endTime,
      resolved: {} as never,
      assignmentHelper: { assertUnchanged },
      assertClosingUnlocked: async () => {
        order.push('closing lock');
      },
      auditHelper: { appendAudit },
      eventOutboxHelper: { enqueueDomainEvent },
    });
  return { run, update, appendAudit, assertUnchanged, enqueueDomainEvent, order };
}

describe('ending a running booking', () => {
  it('stores the end with audit and event, after taking the locks', async () => {
    const endTime = new Date('2026-03-02T15:30:00.000Z');
    const test = setup({ startTime, endTime: null }, endTime);
    await expect(test.run()).resolves.toMatchObject({ endTime });
    expect(test.order).toEqual(['closing lock', 'person lock', 'read']);
    // Only the start: the shift may end under the terms of the next day.
    expect(test.assertUnchanged).toHaveBeenCalledWith(expect.anything(), {}, startTime);
    expect(test.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'BOOKING_ENDED', before: { endTime: null } }),
      expect.anything(),
    );
    expect(test.enqueueDomainEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'booking.ended' }),
      expect.anything(),
    );
  });

  it.each([
    [
      'already ended',
      { startTime, endTime: new Date('2026-03-02T12:00:00.000Z') },
      '2026-03-02T15:00:00.000Z',
      'BOOKING_ALREADY_ENDED',
    ],
    [
      'not started',
      { startTime, endTime: null },
      '2026-03-02T06:59:00.000Z',
      'BOOKING_NOT_STARTED',
    ],
    [
      'forgotten yesterday',
      { startTime, endTime: null },
      '2026-03-03T07:00:00.000Z',
      'BOOKING_END_NEEDS_CORRECTION',
    ],
  ])('refuses a booking that is %s', async (_name, row, end, code) => {
    const test = setup(row, new Date(end));
    await expect(test.run()).rejects.toMatchObject({ response: { code } });
    expect(test.update).not.toHaveBeenCalled();
  });
});
