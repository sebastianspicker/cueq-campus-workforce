import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { assertPersonAvailableForShift } from './roster-availability.helper.js';

const shift = {
  id: 'shift-new',
  shiftType: 'EARLY',
  startTime: new Date('2026-12-29T06:00:00.000Z'),
  endTime: new Date('2026-12-29T14:00:00.000Z'),
};

function neighbour(start: string, end: string) {
  return {
    shift: { startTime: new Date(start), endTime: new Date(end) },
  };
}

const limits = { dailyMaxMinutes: 600, minRestMinutes: 660 };
const dayStart = (date: string) => new Date(`${date}T00:00:00.000Z`);
function absenceOn(startDate: string, endDate = startDate) {
  return {
    id: 'absence-1',
    assignmentId: 'appointment-1',
    type: 'ANNUAL_LEAVE',
    startDate: dayStart(startDate),
    endDate: dayStart(endDate),
  };
}

function tx(options: {
  absence?: ReturnType<typeof absenceOn>;
  assigned?: Array<ReturnType<typeof neighbour>>;
  deployments?: Array<{ startTime: Date; endTime: Date }>;
}) {
  return {
    booking: { findMany: vi.fn().mockResolvedValue([]) },
    onCallDeployment: { findMany: vi.fn().mockResolvedValue(options.deployments ?? []) },
    absence: { findMany: vi.fn().mockResolvedValue(options.absence ? [options.absence] : []) },
    shiftAssignment: { findMany: vi.fn().mockResolvedValue(options.assigned ?? []) },
  };
}

async function conflict(db: ReturnType<typeof tx>, target = shift) {
  const error = await assertPersonAvailableForShift(
    db as never,
    { personId: 'person-1', assignmentId: 'appointment-1' },
    target,
    limits,
  ).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ConflictException);
  return (error as ConflictException).getResponse();
}

describe('assertPersonAvailableForShift', () => {
  it('rejects a shift overlapping an approved absence with ABSENCE_CONFLICT', async () => {
    const db = tx({ absence: absenceOn('2026-12-29') });
    expect(await conflict(db)).toMatchObject({ code: 'ABSENCE_CONFLICT', absenceId: 'absence-1' });
    expect(db.absence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'APPROVED', personId: 'person-1' }),
      }),
    );
  });

  it('lets a person work in one appointment while on leave from another', async () => {
    const elsewhere = { ...absenceOn('2026-12-29'), assignmentId: 'appointment-2' };
    await expect(
      assertPersonAvailableForShift(
        tx({ absence: elsewhere }) as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        shift,
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  it('treats absence days as Berlin days: 00:30 Berlin the day after is free, 22:00 before is not', async () => {
    const at = (start: string, end: string) => ({
      id: 'shift-new',
      shiftType: 'EARLY',
      startTime: new Date(start),
      endTime: new Date(end),
    });
    const absence = absenceOn('2026-12-28');
    // 2026-12-29T00:30 Berlin = 2026-12-28T23:30Z, after the absence's last Berlin day.
    await expect(
      assertPersonAvailableForShift(
        tx({ absence }) as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        at('2026-12-28T23:30:00.000Z', '2026-12-29T07:30:00.000Z'),
        limits,
      ),
    ).resolves.toBeUndefined();
    // 2026-12-28T22:00 Berlin = 21:00Z, still inside the absence.
    expect(
      await conflict(tx({ absence }), at('2026-12-28T21:00:00.000Z', '2026-12-29T05:00:00.000Z')),
    ).toMatchObject({ code: 'ABSENCE_CONFLICT' });
  });

  it('uses Berlin midnight on the DST day 2026-03-29', async () => {
    const absence = absenceOn('2026-03-29');
    const at = (start: string, end: string) => ({
      id: 'shift-new',
      shiftType: 'EARLY',
      startTime: new Date(start),
      endTime: new Date(end),
    });
    // Berlin midnight 2026-03-30 is 2026-03-29T22:00Z (CEST); 21:30Z is still the 29th.
    expect(
      await conflict(tx({ absence }), at('2026-03-29T21:30:00.000Z', '2026-03-30T05:00:00.000Z')),
    ).toMatchObject({ code: 'ABSENCE_CONFLICT' });
    await expect(
      assertPersonAvailableForShift(
        tx({ absence }) as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        at('2026-03-29T22:00:00.000Z', '2026-03-30T06:00:00.000Z'),
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  const newShift = (start: string, end: string) => ({
    id: 'shift-new',
    shiftType: 'LATE',
    startTime: new Date(start),
    endTime: new Date(end),
  });

  it('does not ask for a rest between the parts of a split shift', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-29T07:00:00.000Z', '2026-12-29T11:00:00.000Z')],
    });
    await expect(
      assertPersonAvailableForShift(
        db as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        newShift('2026-12-29T15:00:00.000Z', '2026-12-29T19:00:00.000Z'),
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  it('accepts the second half of a night shift after midnight', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-28T21:00:00.000Z', '2026-12-28T23:30:00.000Z')],
    });
    await expect(
      assertPersonAvailableForShift(
        db as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        newShift('2026-12-29T00:00:00.000Z', '2026-12-29T05:30:00.000Z'),
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects two shifts on one Berlin day with 8 h between them', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-28T23:30:00.000Z', '2026-12-29T05:00:00.000Z')],
    });
    expect(
      await conflict(db, newShift('2026-12-29T13:00:00.000Z', '2026-12-29T19:00:00.000Z')),
    ).toMatchObject({
      code: 'REST_PERIOD_VIOLATION',
      message: 'Rest between shifts is 8h and below 11h.',
    });
  });

  it('rejects 14:00-22:00 followed by 06:00-14:00 the next Berlin day', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-28T13:00:00.000Z', '2026-12-28T21:00:00.000Z')],
    });
    expect(
      await conflict(db, newShift('2026-12-29T05:00:00.000Z', '2026-12-29T13:00:00.000Z')),
    ).toMatchObject({ code: 'REST_PERIOD_VIOLATION' });
  });

  it('rejects 14:00-22:00 followed by 01:00-09:00, which is no longer one shift', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-28T13:00:00.000Z', '2026-12-28T21:00:00.000Z')],
    });
    expect(
      await conflict(db, newShift('2026-12-29T00:00:00.000Z', '2026-12-29T08:00:00.000Z')),
    ).toMatchObject({
      code: 'REST_PERIOD_VIOLATION',
      message: expect.stringContaining('one working day of 16h'),
    });
  });

  it('rejects a single shift above the daily maximum plus the statutory break', async () => {
    expect(
      await conflict(tx({}), newShift('2026-12-29T06:00:00.000Z', '2026-12-29T17:00:00.000Z')),
    ).toMatchObject({
      code: 'DAILY_WORKING_TIME_EXCEEDED',
      message: expect.stringContaining('10.25h'),
    });
    // 10 h 45 min on site are 10 h of work and 45 min of break.
    await expect(
      assertPersonAvailableForShift(
        tx({}) as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        newShift('2026-12-29T06:00:00.000Z', '2026-12-29T16:45:00.000Z'),
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  it('rejects a third shift that fills the day around the clock', async () => {
    const db = tx({
      assigned: [
        neighbour('2026-12-28T23:00:00.000Z', '2026-12-29T07:00:00.000Z'),
        neighbour('2026-12-29T07:00:00.000Z', '2026-12-29T15:00:00.000Z'),
      ],
    });
    expect(
      await conflict(db, newShift('2026-12-29T15:00:00.000Z', '2026-12-29T23:00:00.000Z')),
    ).toMatchObject({ code: 'REST_PERIOD_VIOLATION' });
  });

  it('uses the limits HR has set, not only those of the law', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-28T09:00:00.000Z', '2026-12-28T17:00:00.000Z')],
    });
    const error = await assertPersonAvailableForShift(
      db as never,
      { personId: 'person-1', assignmentId: 'appointment-1' },
      shift,
      {
        dailyMaxMinutes: 600,
        minRestMinutes: 840,
      },
    ).catch((cause: unknown) => cause);
    expect((error as ConflictException).getResponse()).toMatchObject({
      message: 'Rest between shifts is 13h and below 14h.',
    });
  });

  it('rejects less than the minimum rest before the next shift', async () => {
    const db = tx({
      assigned: [neighbour('2026-12-30T00:00:00.000Z', '2026-12-30T08:00:00.000Z')],
    });
    expect(await conflict(db)).toMatchObject({ code: 'REST_PERIOD_VIOLATION' });
  });

  it('accepts 11 h of rest on both sides', async () => {
    const db = tx({
      assigned: [
        neighbour('2026-12-28T11:00:00.000Z', '2026-12-28T19:00:00.000Z'),
        neighbour('2026-12-30T01:00:00.000Z', '2026-12-30T09:00:00.000Z'),
      ],
    });
    await expect(
      assertPersonAvailableForShift(
        db as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        shift,
        limits,
      ),
    ).resolves.toBeUndefined();
  });

  it('owes the full rest again after an on-call deployment', async () => {
    const startTime = new Date(shift.startTime.getTime() - 5 * 3_600_000);
    const endTime = new Date(shift.startTime.getTime() - 2 * 3_600_000);
    expect(await conflict(tx({ deployments: [{ startTime, endTime }] }))).toMatchObject({
      code: 'REST_PERIOD_VIOLATION',
      message: 'Rest between this shift and other work is 2h and below 11h.',
    });
  });

  it('does not blame the new shift for a short rest that already existed', async () => {
    const db = tx({
      assigned: [
        neighbour('2026-12-30T13:00:00.000Z', '2026-12-30T21:00:00.000Z'),
        neighbour('2026-12-31T05:00:00.000Z', '2026-12-31T13:00:00.000Z'),
      ],
    });
    await expect(
      assertPersonAvailableForShift(
        db as never,
        { personId: 'person-1', assignmentId: 'appointment-1' },
        shift,
        limits,
      ),
    ).resolves.toBeUndefined();
  });
});
