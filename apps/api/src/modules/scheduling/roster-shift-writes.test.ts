/** Shift and assignment writes on drafts and published rosters. */
import { describe, expect, it } from 'vitest';
import {
  assignmentRow,
  id,
  planner,
  reason,
  rosterRow,
  shiftRow,
  world,
} from './__tests__/roster-world.js';

const rosterId = id('roster');
const future = () =>
  shiftRow('future', '2099-03-02T06:00:00.000Z', '2099-03-02T14:00:00.000Z', [
    assignmentRow('ada'),
  ]);
const begun = () =>
  shiftRow('begun', '2026-01-05T06:00:00.000Z', '2026-01-05T14:00:00.000Z', [assignmentRow('cy')]);
const night = {
  startTime: '2099-03-31T20:00:00.000Z',
  endTime: '2099-04-01T04:00:00.000Z',
  shiftType: 'NIGHT',
  minStaffing: 1,
};

describe('changing a published roster', () => {
  it('replaces a sick person with a reason, tells both and records it', async () => {
    const { db, service, audit, notifications } = world(rosterRow('PUBLISHED', [future()]));

    await service.unassignRosterShift(planner, rosterId, id('future'), id('row-ada'), undefined, {
      reason,
    });
    await service.assignRosterShift(planner, rosterId, id('future'), {
      personId: id('bea'),
      reason,
    });

    expect(db.shiftAssignment.delete).toHaveBeenCalled();
    expect(db.shiftAssignment.create).toHaveBeenCalled();
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SHIFT_UNASSIGNED', reason }),
      expect.anything(),
    );
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SHIFT_ASSIGNED', reason }),
      expect.anything(),
    );
    expect(notifications.append.mock.calls.map((call) => call[1][0].recipientId)).toEqual([
      'ada',
      id('bea'),
    ]);
  });

  it('asks a colleague again who had agreed to take a shift that now moves', async () => {
    const shift = future();
    const { db, service, notifications } = world(rosterRow('PUBLISHED', [shift]));
    db.shift.update.mockResolvedValue({ ...shift, assignments: [] });
    db.workflowInstance.findMany.mockResolvedValue([
      { id: 'agreed', requestPayload: { toPersonId: 'bea', targetConsentAt: '2099-01-01' } },
      { id: 'unanswered', requestPayload: { toPersonId: 'cy' } },
    ]);

    await service.updateRosterShift(planner, rosterId, id('future'), {
      startTime: '2099-03-02T20:00:00.000Z',
      endTime: '2099-03-03T04:00:00.000Z',
      reason,
    });

    expect(notifications.append).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        recipientId: 'bea',
        messageCode: 'SHIFT_SWAP_CONSENT_REQUESTED',
      }),
    ]);
  });

  it('needs a reason', async () => {
    const { db, service } = world(rosterRow('PUBLISHED', [future()]));
    await expect(
      service.assignRosterShift(planner, rosterId, id('future'), { personId: id('bea') }),
    ).rejects.toMatchObject({ response: { code: 'ROSTER_CHANGE_REASON_REQUIRED' } });
    expect(db.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it('leaves shifts that have begun as they were', async () => {
    const { db, service } = world(rosterRow('PUBLISHED', [begun()]));
    const started = { response: { code: 'SHIFT_ALREADY_STARTED' } };
    await expect(
      service.assignRosterShift(planner, rosterId, id('begun'), { personId: id('bea'), reason }),
    ).rejects.toMatchObject(started);
    await expect(
      service.unassignRosterShift(planner, rosterId, id('begun'), id('row-cy'), undefined, {
        reason,
      }),
    ).rejects.toMatchObject(started);
    await expect(
      service.deleteRosterShift(planner, rosterId, id('begun'), { reason }),
    ).rejects.toMatchObject(started);
    expect(db.shift.delete).not.toHaveBeenCalled();
    expect(db.shiftAssignment.delete).not.toHaveBeenCalled();
  });
});

describe('shift writes', () => {
  it('accepts the last night of the period, which ends in the next one', async () => {
    const { db, service } = world();
    await service.createRosterShift(planner, rosterId, night);
    expect(db.shift.create).toHaveBeenCalled();
  });

  it('refuses a shift that starts outside the period or lasts more than a day', async () => {
    const { db, service } = world();
    await expect(
      service.createRosterShift(planner, rosterId, {
        ...night,
        startTime: '2099-04-01T00:00:00.000Z',
      }),
    ).rejects.toThrow('start inside');
    await expect(
      service.createRosterShift(planner, rosterId, {
        ...night,
        startTime: '2099-03-02T00:00:00.000Z',
        endTime: '2099-03-05T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.shift.create).not.toHaveBeenCalled();
  });

  it('is limited to planners of the unit and to open months', async () => {
    const other = world(rosterRow('DRAFT'), id('other'));
    await expect(other.service.createRosterShift(planner, rosterId, night)).rejects.toThrow(
      'own unit',
    );
    const closed = world();
    closed.closing.assertClosingPeriodUnlockedForRange.mockRejectedValue(new Error('locked'));
    await expect(closed.service.createRosterShift(planner, rosterId, night)).rejects.toThrow(
      'locked',
    );
    expect(other.db.shift.create).not.toHaveBeenCalled();
    expect(closed.db.shift.create).not.toHaveBeenCalled();
  });

  it('refuses a person who already has an overlapping shift', async () => {
    const { db, service } = world(rosterRow('DRAFT', [future()]));
    db.shiftAssignment.findFirst.mockResolvedValue({ shift: future() } as never);
    await expect(
      service.assignRosterShift(planner, rosterId, id('future'), { personId: id('bea') }),
    ).rejects.toThrow('overlapping');
    expect(db.shiftAssignment.create).not.toHaveBeenCalled();
  });

  it('checks the assigned people again when a shift moves, and names who is in the way', async () => {
    const { db, service } = world(rosterRow('DRAFT', [future()]));
    db.absence.findMany.mockResolvedValue([
      {
        id: 'leave',
        assignmentId: 'appointment-ada',
        type: 'ANNUAL_LEAVE',
        startDate: new Date('2099-03-03'),
        endDate: new Date('2099-03-03'),
      },
    ]);
    await expect(
      service.updateRosterShift(planner, rosterId, id('future'), {
        startTime: '2099-03-03T06:00:00.000Z',
        endTime: '2099-03-03T14:00:00.000Z',
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'ABSENCE_CONFLICT',
        personId: 'ada',
        message: expect.stringContaining('Ada ada:'),
      },
    });
    expect(db.shift.update).not.toHaveBeenCalled();
  });
});
