import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  assignmentRow,
  id,
  planner,
  rosterRow,
  shiftRow,
  unit,
  world,
} from './__tests__/roster-world.js';

const rosterId = id('roster');
const early = (day: number, people: string[]) =>
  shiftRow(
    `shift${day}`,
    `2099-03-${String(day).padStart(2, '0')}T06:00:00.000Z`,
    `2099-03-${String(day).padStart(2, '0')}T14:00:00.000Z`,
    people.map((person) => assignmentRow(person, `row${day}${person}`)),
  );

describe('publishing a roster', () => {
  it('names every assignment that stands in the way at once', async () => {
    const roster = rosterRow('DRAFT', [early(2, ['ada']), early(3, ['bea'])]);
    const { db, service } = world(roster);
    db.absence.findMany.mockResolvedValue([
      {
        id: 'leave',
        personId: 'ada',
        assignmentId: 'appointment-ada',
        type: 'ANNUAL_LEAVE',
        startDate: new Date('2099-03-02'),
        endDate: new Date('2099-03-02'),
      },
    ]);
    db.shiftAssignment.findMany.mockResolvedValue([
      {
        personId: 'bea',
        shift: shiftRow('late', '2099-03-02T15:00:00.000Z', '2099-03-02T23:00:00.000Z'),
      },
    ]);

    const error = await service.publishRoster(planner, rosterId).catch((cause) => cause);

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({
      code: 'ROSTER_PUBLISH_CONFLICTS',
      message: expect.stringContaining('Ada ada, 2099-03-02'),
      conflicts: [
        { kind: 'ABSENCE_CONFLICT', personId: 'ada', shiftId: id('shift2') },
        { kind: 'REST_PERIOD_VIOLATION', personId: 'bea', shiftId: id('shift3') },
      ],
    });
    expect(db.roster.update).not.toHaveBeenCalled();
  });

  it('needs the same number of queries for one assignment as for many', async () => {
    const queries = async (days: number) => {
      const roster = rosterRow(
        'DRAFT',
        Array.from({ length: days }, (_, day) => early(day + 1, [`p${day}`])),
      );
      const { db, service, appointments, notifications } = world(roster);
      await service.publishRoster(planner, rosterId);
      return [
        db.absence.findMany,
        db.shiftAssignment.findMany,
        db.$queryRaw,
        appointments.resolveInterval,
        appointments.resolveIntervals,
        notifications.append,
      ].map((mock) => mock.mock.calls.length);
    };
    expect(await queries(20)).toEqual(await queries(1));
  });

  it('tells everyone on the roster', async () => {
    const { service, notifications } = world(rosterRow('DRAFT', [early(2, ['ada', 'bea'])]));
    await service.publishRoster(planner, rosterId);
    expect(notifications.append).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({ recipientId: 'ada', messageCode: 'ROSTER_PUBLISHED' }),
      expect.objectContaining({ recipientId: 'bea', messageCode: 'ROSTER_PUBLISHED' }),
    ]);
  });

  it.each([
    ['has no shift', rosterRow('DRAFT'), { code: 'ROSTER_EMPTY' }],
    [
      'is short of staff',
      rosterRow('DRAFT', [early(2, [])]),
      { shortfalls: [{ shiftId: id('shift2'), shortfall: 1 }] },
    ],
  ])('is refused when the roster %s', async (_case, roster, response) => {
    const { db, service } = world(roster);
    await expect(service.publishRoster(planner, rosterId)).rejects.toMatchObject({ response });
    expect(db.roster.update).not.toHaveBeenCalled();
  });

  it('is refused for a published roster, another unit and a closed month', async () => {
    await expect(
      world(rosterRow('PUBLISHED')).service.publishRoster(planner, rosterId),
    ).rejects.toThrow('DRAFT');
    await expect(
      world(rosterRow('DRAFT'), id('other')).service.publishRoster(planner, rosterId),
    ).rejects.toThrow('own unit');

    const closed = world(rosterRow('DRAFT', [early(2, ['ada'])]));
    closed.closing.assertClosingPeriodUnlockedForRange.mockRejectedValue(new Error('locked'));
    await expect(closed.service.publishRoster(planner, rosterId)).rejects.toThrow('locked');
    expect(closed.db.roster.update).not.toHaveBeenCalled();
  });
});

describe('finding and removing rosters', () => {
  it('refuses a period that overlaps an existing roster', async () => {
    const { db, service } = world();
    db.roster.findFirst.mockResolvedValue({ id: 'existing' });
    await expect(
      service.createRoster(planner, {
        organizationUnitId: unit,
        periodStart: '2099-03-15T00:00:00.000Z',
        periodEnd: '2099-04-15T00:00:00.000Z',
      }),
    ).rejects.toThrow('overlapping period');
    expect(db.roster.create).not.toHaveBeenCalled();
  });

  it('refuses a period of more than a quarter', async () => {
    await expect(
      world().service.createRoster(planner, {
        organizationUnitId: unit,
        periodStart: '2099-01-01T00:00:00.000Z',
        periodEnd: '2109-01-01T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("lists the unit's drafts for a planner and only published rosters for a team lead", async () => {
    const { db, service } = world();
    db.roster.findMany.mockResolvedValue([{ ...rosterRow('DRAFT'), _count: { shifts: 3 } }]);

    await expect(service.listRosters(planner, {})).resolves.toMatchObject({
      items: [{ id: rosterId, status: 'DRAFT', organizationUnitName: 'Gate', shiftCount: 3 }],
      nextCursor: null,
    });
    expect(db.roster.findMany.mock.calls[0]?.[0].where).toMatchObject({ organizationUnitId: unit });
    await service.listRosters({ role: 'TEAM_LEAD' } as never, {});
    expect(db.roster.findMany.mock.calls[1]?.[0].where).toMatchObject({ status: 'PUBLISHED' });
    await expect(service.listRosters(planner, { organizationUnitId: id('other') })).rejects.toThrow(
      'same organization unit',
    );
  });

  it('deletes a draft with its shifts and records who did', async () => {
    const { db, service, audit } = world(rosterRow('DRAFT', [early(2, ['ada'])]));
    await expect(service.deleteRoster(planner, rosterId)).resolves.toMatchObject({ deleted: true });
    expect(db.shiftAssignment.deleteMany).toHaveBeenCalled();
    expect(db.shift.deleteMany).toHaveBeenCalled();
    expect(db.roster.delete).toHaveBeenCalledWith({ where: { id: rosterId } });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ROSTER_DELETED', actorId: id('actor') }),
      expect.anything(),
    );
  });

  it('keeps a published roster with shifts and a draft with booked time', async () => {
    const published = world(rosterRow('PUBLISHED', [early(2, ['ada'])]));
    await expect(published.service.deleteRoster(planner, rosterId)).rejects.toMatchObject({
      response: { code: 'ROSTER_NOT_DELETABLE' },
    });
    const booked = world(rosterRow('DRAFT', [{ ...early(2, []), _count: { bookings: 1 } }]));
    await expect(booked.service.deleteRoster(planner, rosterId)).rejects.toMatchObject({
      response: { code: 'ROSTER_HAS_BOOKINGS' },
    });
    expect(published.db.roster.delete).not.toHaveBeenCalled();
    expect(booked.db.roster.delete).not.toHaveBeenCalled();
  });

  it('shows an employee their shifts of a roster that starts later', async () => {
    const { db, service } = world();
    const shift = early(2, []);
    db.shiftAssignment.findMany.mockResolvedValue([
      {
        personId: id('actor'),
        assignmentId: 'appointment',
        shift: { ...shift, roster: { organizationUnitId: unit, organizationUnit: { name: 'G' } } },
      },
    ]);

    await expect(service.ownShifts({ role: 'EMPLOYEE' } as never, {})).resolves.toMatchObject({
      items: [{ shiftId: shift.id, organizationUnitName: 'G' }],
    });
    expect(db.shiftAssignment.findMany.mock.calls[0]?.[0].where).toMatchObject({
      personId: { in: [id('actor')] },
      shift: { roster: { status: 'PUBLISHED' } },
    });
  });

  it('shows the current roster of the chosen appointment', async () => {
    const { db, service, appointments } = world();
    db.roster.findFirst.mockResolvedValue(rosterRow('PUBLISHED'));
    await service.currentRoster(planner, { assignmentId: id('second') });
    expect(appointments.resolveInterval).toHaveBeenCalledWith(
      id('actor'),
      expect.any(Date),
      undefined,
      id('second'),
    );
  });
});
