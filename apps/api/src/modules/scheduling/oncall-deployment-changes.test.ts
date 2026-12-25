/** Correcting and removing a recorded call-out, together with the hours booked for it. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  appointment,
  bookingRow,
  employee,
  hr,
  id,
  person,
  planner,
  rotationRow,
  world,
} from './__tests__/oncall-world.js';
import { correctCallOut } from '../../application/roster/deployment-booking-sync.js';

const reason = 'The end was entered wrongly.';
const recorded = {
  id: id('deployment'),
  personId: person,
  assignmentId: appointment,
  rotationId: id('rotation'),
  startTime: new Date('2099-03-03T02:00:00.000Z'),
  endTime: new Date('2099-03-03T06:00:00.000Z'),
  remote: true,
  ticketReference: null,
  description: null,
  rotation: rotationRow('2099-03-01T00:00:00Z', '2099-03-08T00:00:00Z'),
};
const own = {
  ...bookingRow('2099-03-03T02:00:00Z', '2099-03-03T06:00:00Z', 'DEPLOYMENT'),
  source: 'MANUAL',
};
const shorter = { endTime: '2099-03-03T03:00:00.000Z', reason };

beforeAll(() => vi.useFakeTimers({ now: new Date('2099-03-03T08:00:00Z'), toFake: ['Date'] }));
afterAll(() => vi.useRealTimers());

/** The call-out with these bookings inside it. */
function recordedWorld(bookings: Array<typeof own> = [own], actor?: Parameters<typeof world>[1]) {
  const f = world(undefined, actor);
  f.db.onCallDeployment.findUnique.mockResolvedValue(recorded);
  f.db.booking.findMany.mockImplementation(async ({ where }) => (where.timeType ? bookings : []));
  f.db.auditEntry.findMany.mockResolvedValue([
    {
      action: 'BOOKING_CREATED',
      entityId: own.id,
      before: null,
      after: { onCallDeploymentId: recorded.id },
    },
  ]);
  return f;
}

describe('correcting a call-out', () => {
  it('moves the call-out and the booking made for it together', async () => {
    const f = recordedWorld();

    await expect(f.service.updateOnCallDeployment(hr, recorded.id, shorter)).resolves.toMatchObject(
      { endTime: new Date(shorter.endTime) },
    );

    expect(f.db.booking.update).toHaveBeenCalledWith({
      where: { id: own.id },
      data: { startTime: recorded.startTime, endTime: new Date(shorter.endTime) },
    });
    expect(f.db.onCallDeployment.update).toHaveBeenCalled();
    expect(f.auditActions()).toEqual(['BOOKING_UPDATED', 'ONCALL_DEPLOYMENT_UPDATED']);
    expect(f.events).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'booking.updated', aggregateId: own.id }),
      f.db,
    );
  });

  it.each([
    ['inside the call-out', '2099-03-03T02:30:00Z', '2099-03-03T05:00:00Z'],
    ['with exactly its times', '2099-03-03T02:00:00Z', '2099-03-03T06:00:00Z'],
  ])('refuses a new end that would cut a measured punch %s', async (_name, start, end) => {
    const punch = { ...bookingRow(start, end, 'DEPLOYMENT'), id: id('punch') };
    const f = recordedWorld([punch]);

    await expect(f.service.updateOnCallDeployment(hr, recorded.id, shorter)).rejects.toMatchObject({
      response: { code: 'DEPLOYMENT_BOOKING_OVERLAP', bookingId: punch.id },
    });
    expect(f.db.onCallDeployment.update).not.toHaveBeenCalled();
  });

  it('leaves a punch with exactly its times as measured when the call-out gets longer', async () => {
    const punch = { ...own, id: id('punch') };
    const f = recordedWorld([punch]);
    f.db.booking.findMany.mockResolvedValue([punch]);
    await f.service.updateOnCallDeployment(hr, recorded.id, {
      endTime: '2099-03-03T07:00:00.000Z',
      reason,
    });
    expect(f.db.booking.update).not.toHaveBeenCalled();
    expect(f.db.onCallDeployment.update).toHaveBeenCalled();
  });

  it.each([
    ['the person on call', employee, { id: person, organizationUnitId: id('other') }, true],
    ['the planner of the unit', planner, undefined, true],
    ['a colleague', employee, undefined, false],
    ['a planner elsewhere', planner, { id: id('a'), organizationUnitId: id('other') }, false],
  ])('for %s: change and removal', async (_name, user, actor, allowed) => {
    const { service, db } = recordedWorld(undefined, actor);
    const attempts = [
      service.updateOnCallDeployment(user, recorded.id, shorter),
      service.deleteOnCallDeployment(user, recorded.id, { reason }),
    ];
    for (const attempt of attempts) {
      if (allowed) await expect(attempt).resolves.toBeTruthy();
      else await expect(attempt).rejects.toMatchObject({ status: 403 });
    }
    expect(db.onCallDeployment.delete).toHaveBeenCalledTimes(allowed ? 1 : 0);
  });

  it('refuses a locked month and a time outside the rotation', async () => {
    const f = recordedWorld();
    await expect(
      f.service.updateOnCallDeployment(hr, recorded.id, {
        endTime: '2099-03-09T03:00:00.000Z',
        reason,
      }),
    ).rejects.toThrow();
    f.closing.assertClosingPeriodUnlockedForRangeInTransaction.mockRejectedValue(
      new Error('CLOSING_PERIOD_LOCKED'),
    );
    await expect(f.service.updateOnCallDeployment(hr, recorded.id, shorter)).rejects.toThrow(
      'LOCKED',
    );
    expect(f.db.booking.update).not.toHaveBeenCalled();
    expect(f.db.onCallDeployment.update).not.toHaveBeenCalled();
  });
});

describe('removing a call-out', () => {
  it('removes the booking made for it', async () => {
    const f = recordedWorld();

    await expect(f.service.deleteOnCallDeployment(hr, recorded.id, { reason })).resolves.toEqual({
      deleted: true,
      deploymentId: recorded.id,
    });

    expect(f.db.booking.delete).toHaveBeenCalledWith({ where: { id: own.id } });
    expect(f.db.onCallDeployment.delete).toHaveBeenCalledWith({ where: { id: recorded.id } });
    expect(f.auditActions()).toEqual(['BOOKING_DELETED', 'ONCALL_DEPLOYMENT_DELETED']);
    expect(f.events).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'booking.updated' }),
      f.db,
    );
  });

  it('keeps a booking with its times that was not made for it', async () => {
    const f = recordedWorld([{ ...own, id: id('punch') }]);
    await f.service.deleteOnCallDeployment(hr, recorded.id, { reason });
    expect(f.db.booking.delete).not.toHaveBeenCalled();
    expect(f.db.onCallDeployment.delete).toHaveBeenCalled();
  });

  it('gives a punch it had re-typed its time type back', async () => {
    const punch = bookingRow('2099-03-03T02:00:00Z', '2099-03-03T06:00:00Z', 'DEPLOYMENT');
    const f = recordedWorld([punch]);
    f.db.auditEntry.findMany.mockResolvedValue([
      {
        entityId: punch.id,
        before: { timeTypeId: 'type-WORK' },
        after: { onCallDeploymentId: recorded.id },
      },
    ]);

    await f.service.deleteOnCallDeployment(hr, recorded.id, { reason });

    expect(f.db.booking.delete).not.toHaveBeenCalled();
    expect(f.db.booking.update).toHaveBeenCalledWith({
      where: { id: punch.id },
      data: { timeTypeId: 'type-WORK' },
    });
  });

  it('keeps hours that are allocated to a project, and the call-out with them', async () => {
    const f = recordedWorld();
    f.db.projectTimeAllocation.aggregate.mockResolvedValue({ _sum: { minutes: 30 } });

    await expect(
      f.service.deleteOnCallDeployment(hr, recorded.id, { reason }),
    ).rejects.toMatchObject({ response: { code: 'DEPLOYMENT_BOOKING_ALLOCATED' } });
    expect(f.db.onCallDeployment.delete).not.toHaveBeenCalled();
  });

  it('needs a reason', async () => {
    const f = recordedWorld();
    await expect(
      f.service.deleteOnCallDeployment(hr, recorded.id, { reason: 'short' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe('a booking of a call-out corrected elsewhere', () => {
  const before = { startTime: recorded.startTime, endTime: recorded.endTime };
  const run = async (
    after: (typeof before & { category?: string }) | null,
    setup: (f: ReturnType<typeof world>) => void = () => {},
  ) => {
    const f = world();
    f.db.onCallDeployment.findFirst.mockImplementation(async ({ where }) =>
      where.id ? null : recorded,
    );
    setup(f);
    const category = 'DEPLOYMENT';
    const { callOut } = await correctCallOut(
      f.db as never,
      person,
      { ...before, category },
      after && { category, ...after },
    );
    return { f, callOut };
  };

  it('moves the call-out with it', async () => {
    const after = { startTime: recorded.startTime, endTime: new Date(shorter.endTime) };
    const { f, callOut } = await run(after);
    expect(f.db.onCallDeployment.update).toHaveBeenCalledWith({
      where: { id: recorded.id },
      data: after,
    });
    const iso = (span: typeof before) => ({
      startTime: span.startTime.toISOString(),
      endTime: span.endTime.toISOString(),
    });
    expect(callOut).toEqual({
      deploymentId: recorded.id,
      before: iso(before),
      after: iso(after),
    });
  });

  it.each([
    ['is cancelled', null],
    ['becomes ordinary work', { ...before, category: 'WORK' }],
  ])('removes the call-out when it %s', async (_name, after) => {
    const { f } = await run(after);
    expect(f.db.onCallDeployment.delete).toHaveBeenCalledWith({ where: { id: recorded.id } });
  });

  it('keeps a call-out that other booked presence still shows', async () => {
    const { f, callOut } = await run(null, (f) =>
      f.db.booking.findFirst.mockResolvedValue({ id: 'other' }),
    );
    expect(callOut).toBeUndefined();
    expect(f.db.onCallDeployment.delete).not.toHaveBeenCalled();
  });
});
