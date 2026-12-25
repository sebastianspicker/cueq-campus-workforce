import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { absencePlanningConflicts, warnPlannersAboutAbsence } from './absence-planning.js';

const absence = {
  id: 'absence',
  personId: 'ada',
  assignmentId: 'library',
  type: 'ANNUAL_LEAVE' as const,
  startDate: new Date('2099-03-02T00:00:00Z'),
  endDate: new Date('2099-03-06T00:00:00Z'),
};

const assigned = (assignmentId: string) => ({
  personId: 'ada',
  assignmentId,
  shift: {
    id: `shift-${assignmentId}`,
    rosterId: `roster-${assignmentId}`,
    startTime: new Date('2099-03-03T06:00:00Z'),
    endTime: new Date('2099-03-03T14:00:00Z'),
    shiftType: 'EARLY',
    roster: { organizationUnitId: 'gate', organizationUnit: { name: 'Gate' } },
  },
});

function world() {
  return {
    shiftAssignment: {
      findMany: vi.fn().mockResolvedValue([assigned('library'), assigned('institute')]),
    },
    onCallRotation: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    person: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { id: 'lead', role: 'TEAM_LEAD', organizationUnitId: 'gate', employmentAssignments: [] },
        ]),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ firstName: 'Ada', lastName: 'L' }),
    },
    absence: { findUnique: vi.fn().mockResolvedValue(absence) },
    workflowInstance: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    auditEntry: { findMany: vi.fn().mockResolvedValue([]) },
    employmentTerm: { findMany: vi.fn().mockResolvedValue([]) },
    employmentAssignment: { findMany: vi.fn().mockResolvedValue([]) },
  };
}

describe('planned work during an absence', () => {
  it('tells the planners of the unit, once per roster and only for this appointment', async () => {
    const db = world();
    const notifications = { append: vi.fn() };

    await warnPlannersAboutAbsence(notifications, db as never, absence);

    expect(notifications.append).toHaveBeenCalledTimes(1);
    expect(notifications.append).toHaveBeenCalledWith(db, [
      expect.objectContaining({
        recipientId: 'lead',
        resourceId: 'roster-library',
        messageCode: 'ROSTER_ABSENCE_CONFLICT',
      }),
    ]);
  });

  it('shows the approver the shifts, without the kind of absence', async () => {
    const db = world();
    db.workflowInstance.findFirst.mockResolvedValue({ id: 'workflow' });

    const result = await absencePlanningConflicts(
      db as never,
      { id: 'boss', role: 'TEAM_LEAD' },
      'absence',
    );

    expect(result).toMatchObject({
      firstName: 'Ada',
      shifts: [{ shiftId: 'shift-library', organizationUnitName: 'Gate' }],
    });
    expect(JSON.stringify(result)).not.toContain('ANNUAL_LEAVE');
    expect(db.workflowInstance.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ approverId: 'boss' }) }),
    );
  });

  it.each([
    ['WORKFLOW_ESCALATED', true],
    ['WORKFLOW_DELEGATED', false],
  ])('after %s the earlier approver sees it: %s', async (action, seen) => {
    const db = world();
    db.workflowInstance.findMany.mockResolvedValue([
      { id: 'w1', type: 'LEAVE_REQUEST', assignmentId: 'library' },
    ]);
    db.auditEntry.findMany.mockResolvedValue([
      { entityId: 'w1', action, before: { approverId: 'boss' }, after: { approverId: 'hr' } },
    ]);
    const answer = absencePlanningConflicts(
      db as never,
      { id: 'boss', role: 'TEAM_LEAD' },
      'absence',
    );
    if (seen) await expect(answer).resolves.toMatchObject({ firstName: 'Ada' });
    else await expect(answer).rejects.toThrow(ForbiddenException);
  });

  it('shows nothing to a lead who does not decide the request', async () => {
    await expect(
      absencePlanningConflicts(world() as never, { id: 'other', role: 'TEAM_LEAD' }, 'absence'),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('whether the viewer can see who else is away', () => {
  const appointment = (organizationUnitId: string) => ({
    employmentStartDate: null,
    employmentEndDate: null,
    terms: [{ organizationUnitId, effectiveFrom: null, effectiveTo: null }],
  });
  const covered = async (role: 'HR' | 'ADMIN', viewerUnit: string) => {
    const db = {
      ...world(),
      employmentAssignment: {
        findMany: vi.fn(async ({ where }: { where: { personId?: string } }) => [
          appointment(where.personId ? viewerUnit : 'library'),
        ]),
      },
    };
    const result = await absencePlanningConflicts(db as never, { id: 'boss', role }, 'absence');
    return result.unitCalendarVisible;
  };

  it('is true only for someone whose calendar shows the unit of the absence', async () => {
    await expect(covered('HR', 'library')).resolves.toBe(true);
    await expect(covered('HR', 'hr-office')).resolves.toBe(false);
    // Administrators have no team calendar.
    await expect(covered('ADMIN', 'library')).resolves.toBe(false);
  });

  it('counts only the appointment whose calendar is open', async () => {
    const own = [
      { id: 'in-library', ...appointment('library') },
      { id: 'in-institute', ...appointment('institute') },
    ];
    const findMany = vi.fn(async ({ where }: { where: { personId?: string; id?: string } }) =>
      where.personId ? own.filter(({ id }) => !where.id || id === where.id) : [own[0]],
    );
    const db = { ...world(), employmentAssignment: { findMany } };
    const visible = async (assignmentId?: string) => {
      const actor = { id: 'boss', role: 'HR' as const, assignmentId };
      return (await absencePlanningConflicts(db as never, actor, 'absence')).unitCalendarVisible;
    };

    await expect(visible()).resolves.toBe(true);
    await expect(visible('in-library')).resolves.toBe(true);
    await expect(visible('in-institute')).resolves.toBe(false);
  });
});
