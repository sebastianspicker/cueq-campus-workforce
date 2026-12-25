import { describe, expect, it, vi } from 'vitest';
import { assertNoAbsenceForbidsWork, writeBookingCreation } from './booking-create.writer.js';

const personId = 'c000000000000000000000001';
const assignmentId = 'c000000000000000000000002';

function run(setup: { absences?: unknown[]; timeType?: unknown; start?: Date } = {}) {
  const create = vi.fn(async ({ data }) => ({
    ...data,
    id: 'booking',
    timeType: { code: 'WORK' },
  }));
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    booking: { findFirst: vi.fn().mockResolvedValue(null), create },
    absence: { findMany: vi.fn().mockResolvedValue(setup.absences ?? []) },
    timeType: {
      findUnique: vi.fn().mockResolvedValue(setup.timeType ?? { isActive: true }),
    },
  };
  const startTime = setup.start ?? new Date('2026-08-04T06:00:00.000Z');
  const endTime = new Date(startTime.getTime() + 4 * 3_600_000);
  const result = writeBookingCreation(tx as never, {
    actorId: personId,
    parsed: { personId, timeTypeId: 'type', source: 'WEB' } as never,
    resolved: {} as never,
    startTime,
    endTime,
    from: startTime,
    assignmentHelper: {
      assertUnchanged: vi.fn().mockResolvedValue({ assignment: { id: assignmentId } }),
    },
    assertClosingUnlocked: async () => {},
    auditHelper: { appendAudit: vi.fn() },
    eventOutboxHelper: { enqueueDomainEvent: vi.fn() },
  });
  return { result, create };
}

const absence = (type: string, appointment = assignmentId) => ({
  type,
  assignmentId: appointment,
});

describe('booking a day with an absence', () => {
  it.each(['ANNUAL_LEAVE', 'COMP_TIME', 'PARENTAL'])('refuses work during %s', async (type) => {
    const { result, create } = run({ absences: [absence(type)] });

    await expect(result).rejects.toMatchObject({ response: { code: 'ABSENCE_CONFLICT' } });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['SICK', 'TRAVEL', 'TRAINING'])('keeps work during %s', async (type) => {
    await expect(run({ absences: [absence(type)] }).result).resolves.toMatchObject({
      id: 'booking',
    });
  });

  it('keeps work in an appointment the leave is not for', async () => {
    await expect(
      run({ absences: [absence('ANNUAL_LEAVE', 'other')] }).result,
    ).resolves.toMatchObject({ id: 'booking' });
  });
});

it('checks a correction only for days the booking does not touch yet', async () => {
  const findMany = vi.fn(async () => [absence('ANNUAL_LEAVE')]);
  const corrected = (from: string, to: string) =>
    assertNoAbsenceForbidsWork(
      { absence: { findMany } } as never,
      { personId, assignmentId, startTime: new Date(from), endTime: new Date(to) },
      // Monday 22:00 to Tuesday 06:30 in Berlin.
      {
        startTime: new Date('2026-11-02T21:00:00Z'),
        endTime: new Date('2026-11-03T05:30:00Z'),
      },
    );

  await corrected('2026-11-02T21:00:00Z', '2026-11-03T05:00:00Z');
  expect(findMany).not.toHaveBeenCalled();
  await expect(corrected('2026-11-03T21:00:00Z', '2026-11-04T05:00:00Z')).rejects.toMatchObject({
    response: { code: 'ABSENCE_CONFLICT' },
  });
  const wednesday = new Date('2026-11-04T00:00:00Z');
  expect(findMany).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      where: expect.objectContaining({
        OR: [{ startDate: { lte: wednesday }, endDate: { gte: wednesday } }],
      }),
    }),
  );
});

it('refuses a switched-off time type', async () => {
  const { result, create } = run({ timeType: { isActive: false } });

  await expect(result).rejects.toMatchObject({
    status: 400,
    response: { code: 'TIME_TYPE_INACTIVE' },
  });
  expect(create).not.toHaveBeenCalled();
});

it('refuses a booking that lies after tomorrow', async () => {
  const { result, create } = run({ start: new Date(Date.now() + 3 * 86_400_000) });

  await expect(result).rejects.toMatchObject({ response: { code: 'BOOKING_IN_FUTURE' } });
  expect(create).not.toHaveBeenCalled();
});
