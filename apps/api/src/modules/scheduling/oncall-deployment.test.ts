import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  appointment,
  bookingRow,
  employee,
  hr,
  id,
  person,
  planner,
  rotationId,
  world,
} from './__tests__/oncall-world.js';

const call = {
  personId: person,
  rotationId,
  startTime: '2099-03-03T00:30:00.000Z',
  endTime: '2099-03-03T03:00:00.000Z',
};

// A call-out is recorded after the fact: the clock stands after it and before the next shift.
beforeAll(() => vi.useFakeTimers({ now: new Date('2099-03-03T04:00:00Z'), toFake: ['Date'] }));
afterAll(() => vi.useRealTimers());

describe('recording an on-call deployment', () => {
  it('counts a punch inside the call-out instead of booking the time twice', async () => {
    const f = world();
    const punch = bookingRow(call.startTime, call.endTime);
    f.db.booking.findMany.mockResolvedValue([punch]);

    await expect(f.service.createOnCallDeployment(hr, call)).resolves.toMatchObject({
      personId: person,
    });

    expect(f.db.booking.create).not.toHaveBeenCalled();
    expect(f.db.booking.update).toHaveBeenCalledWith({
      where: { id: punch.id },
      data: { timeTypeId: 'type-DEPLOYMENT' },
    });
    expect(f.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'BOOKING_UPDATED',
        entityId: punch.id,
        before: {
          timeTypeId: 'type-WORK',
          startTime: call.startTime,
          endTime: call.endTime,
        },
      }),
      f.db,
    );
    expect(f.events).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'booking.updated', aggregateId: punch.id }),
      f.db,
    );
  });

  it.each([
    ['reaches beyond the call-out', bookingRow('2099-03-03T00:00:00Z', call.endTime)],
    ['has no end yet', bookingRow(call.startTime, null)],
    ['belongs to another appointment', bookingRow(call.startTime, call.endTime, 'WORK', 'b')],
  ])('refuses a booking that %s and names it', async (_case, booking) => {
    const f = world();
    f.db.booking.findMany.mockResolvedValue([booking]);

    await expect(f.service.createOnCallDeployment(hr, call)).rejects.toMatchObject({
      response: { code: 'DEPLOYMENT_BOOKING_OVERLAP', bookingId: booking.id },
    });
    expect(f.db.onCallDeployment.create).not.toHaveBeenCalled();
  });

  it('audits and announces the working time it books', async () => {
    const f = world();

    await f.service.createOnCallDeployment(hr, call);

    expect(f.db.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          timeTypeId: 'type-DEPLOYMENT',
          assignmentId: appointment,
        }),
      }),
    );
    expect(f.auditActions()).toEqual(['BOOKING_CREATED', 'ONCALL_DEPLOYMENT_CREATED']);
    expect(f.events).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'booking.created' }),
      f.db,
    );
  });

  it('fails when there is no time type to count the hours under', async () => {
    const f = world();
    f.db.timeType.findFirst.mockResolvedValue(null);

    await expect(f.service.createOnCallDeployment(hr, call)).rejects.toMatchObject({
      response: { code: 'DEPLOYMENT_TIME_TYPE_MISSING' },
    });
    expect(f.db.onCallDeployment.create).not.toHaveBeenCalled();
  });

  it('refuses a second call-out over the same time', async () => {
    const f = world();
    f.db.onCallDeployment.findFirst.mockResolvedValue({ id: 'other' });

    await expect(f.service.createOnCallDeployment(hr, call)).rejects.toMatchObject({
      response: { code: 'ONCALL_DEPLOYMENT_OVERLAP' },
    });
  });

  it('refuses a time outside the rotation and a locked month', async () => {
    const f = world();
    await expect(
      f.service.createOnCallDeployment(hr, {
        ...call,
        startTime: '2099-02-28T00:30:00.000Z',
        endTime: '2099-02-28T01:00:00.000Z',
      }),
    ).rejects.toThrow('within rotation window');

    f.closing.assertClosingPeriodUnlockedForRangeInTransaction.mockRejectedValue(
      new Error('CLOSING_PERIOD_LOCKED'),
    );
    await expect(f.service.createOnCallDeployment(hr, call)).rejects.toThrow('LOCKED');
    expect(f.db.onCallDeployment.create).not.toHaveBeenCalled();
  });

  it('tells the planners when the next shift now starts too early', async () => {
    const f = world();
    f.db.shiftAssignment.findMany.mockResolvedValue([
      {
        personId: person,
        assignmentId: appointment,
        shift: {
          id: id('shift'),
          rosterId: id('roster'),
          startTime: new Date('2099-03-03T05:00:00Z'),
          endTime: new Date('2099-03-03T13:00:00Z'),
          shiftType: 'EARLY',
          roster: { organizationUnitId: 'unit', organizationUnit: { name: 'Gate' } },
        },
      },
    ]);
    f.db.person.findMany.mockResolvedValue([
      {
        id: 'planner',
        role: 'SHIFT_PLANNER',
        organizationUnitId: 'unit',
        employmentAssignments: [],
      },
    ]);
    f.db.onCallDeployment.findMany.mockResolvedValue([
      { startTime: new Date(call.startTime), endTime: new Date(call.endTime) },
    ]);

    await f.service.createOnCallDeployment(hr, call);

    expect(f.notifications.append).toHaveBeenCalledWith(f.db, [
      expect.objectContaining({
        recipientId: 'planner',
        resourceType: 'Roster',
        resourceId: id('roster'),
        messageCode: 'ROSTER_REST_CONFLICT',
      }),
    ]);
  });
});

it('refuses a call-out that lies after tomorrow', async () => {
  const f = world();
  await expect(
    f.service.createOnCallDeployment(hr, {
      ...call,
      startTime: '2099-03-07T00:30:00.000Z',
      endTime: '2099-03-07T01:00:00.000Z',
    }),
  ).rejects.toMatchObject({ response: { code: 'BOOKING_IN_FUTURE' } });
});

describe('who may record a call-out', () => {
  const elsewhere = { id: id('actor'), organizationUnitId: id('other') };

  it('lets people record it for their own duty, and planners for that of their unit', async () => {
    const own = world(undefined, { ...elsewhere, id: person });
    await expect(own.service.createOnCallDeployment(employee, call)).resolves.toBeTruthy();
    const planned = world();
    await expect(planned.service.createOnCallDeployment(planner, call)).resolves.toBeTruthy();
  });

  it.each([
    ['a colleague', employee, undefined],
    ['the planner of another unit', planner, elsewhere],
  ])('refuses %s', async (_name, user, actor) => {
    const f = world(undefined, actor);
    await expect(f.service.createOnCallDeployment(user, call)).rejects.toMatchObject({
      status: 403,
    });
    expect(f.db.onCallDeployment.create).not.toHaveBeenCalled();
  });
});
