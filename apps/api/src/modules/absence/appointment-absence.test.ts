import { AbsenceStatus } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { writeAbsenceCreation } from './absence-create.writer.js';

const personId = 'c000000000000000000000001';
const assignmentId = 'c000000000000000000000002';
const otherAssignmentId = 'c000000000000000000000003';
function fixture(existingAssignmentId: string) {
  const start = new Date('2026-09-07T00:00:00Z');
  const end = new Date('2026-09-08T00:00:00Z');
  const resolved = {
    assignment: { id: assignmentId },
    organizationUnitId: 'unit',
    supervisorId: null,
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    absence: {
      findFirst: vi.fn(async ({ where }) =>
        !where.assignmentId || where.assignmentId === existingAssignmentId
          ? { id: 'existing' }
          : null,
      ),
      create: vi.fn(async ({ data }) => ({ id: 'new', ...data })),
      findMany: vi.fn().mockResolvedValue([]),
    },
    person: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const run = () =>
    writeAbsenceCreation(tx as never, {
      actorId: personId,
      parsed: {
        personId,
        assignmentId,
        type: 'SICK',
        startDate: '2026-09-07',
        endDate: '2026-09-08',
      },
      resolved: resolved as never,
      start,
      end,
      endExclusive: new Date('2026-09-09T00:00:00Z'),
      daySpan: 2,
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
      assertClosingUnlocked: vi.fn(),
      workflowRuntimeService: { buildWorkflowAssignment: vi.fn() },
      auditHelper: { appendAudit: vi.fn() },
      notifications: { append: vi.fn() },
    });
  return { tx, run };
}
describe('concurrent appointment absences', () => {
  it('records the same absence dates independently for a second appointment', async () => {
    const f = fixture(otherAssignmentId);
    await expect(f.run()).resolves.toMatchObject({ personId, assignmentId });
    expect(f.tx.absence.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ personId, assignmentId }) }),
    );
  });
  it('still rejects overlapping absence dates in the same appointment', async () => {
    const f = fixture(assignmentId);
    await expect(f.run()).rejects.toThrow('Absence overlaps');
    expect(f.tx.absence.create).not.toHaveBeenCalled();
  });
});

/** Approved leave from 5 to 16 October, sick from 7 to 9 October. */
function sickness(leaveType: string) {
  const day = (date: number) => new Date(Date.UTC(2026, 9, date));
  const resolved = {
    assignment: { id: assignmentId },
    organizationUnitId: 'unit',
    supervisorId: null,
  };
  const leave = {
    id: 'leave',
    personId,
    assignmentId,
    type: leaveType,
    status: AbsenceStatus.APPROVED,
    startDate: day(5),
    endDate: day(16),
    note: null,
  };
  const created: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    absence: {
      findFirst: vi.fn(async ({ where }) =>
        where.type?.notIn?.includes(leaveType) ? null : leave,
      ),
      findMany: vi.fn(async ({ where }) => (where.type.in.includes(leaveType) ? [leave] : [])),
      update: vi.fn(async ({ data }) => ({ ...leave, ...data })),
      create: vi.fn(async ({ data }) => {
        created.push(data);
        return { id: `new-${created.length}`, ...data };
      }),
    },
    employmentTerm: {
      findMany: vi.fn().mockResolvedValue([
        {
          organizationUnitId: 'unit',
          workingDays: [1, 2, 3, 4, 5],
          holidayCalendar: { holidayDates: [], region: 'DE-NW' },
          effectiveFrom: null,
          effectiveTo: null,
        },
      ]),
    },
    workflowInstance: { findMany: vi.fn().mockResolvedValue([]) },
    person: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const run = () =>
    writeAbsenceCreation(tx as never, {
      actorId: personId,
      parsed: { personId, type: 'SICK', startDate: '2026-10-07', endDate: '2026-10-09' },
      resolved: resolved as never,
      start: day(7),
      end: day(9),
      endExclusive: day(10),
      daySpan: 3,
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
      assertClosingUnlocked: vi.fn(),
      workflowRuntimeService: { buildWorkflowAssignment: vi.fn() },
      auditHelper: { appendAudit: vi.fn() },
      notifications: { append: vi.fn() },
    });
  return { tx, run, created };
}

describe('sickness during leave', () => {
  it('records the sickness and gives the sick days back', async () => {
    const f = sickness('ANNUAL_LEAVE');
    await f.run();
    expect(f.tx.absence.update).toHaveBeenCalledWith({
      where: { id: 'leave' },
      data: {
        startDate: new Date('2026-10-05T00:00:00Z'),
        endDate: new Date('2026-10-06T00:00:00Z'),
        days: 2,
      },
    });
    expect(f.created).toEqual([
      expect.objectContaining({
        type: 'ANNUAL_LEAVE',
        status: AbsenceStatus.APPROVED,
        startDate: new Date('2026-10-10T00:00:00Z'),
        days: 5,
      }),
      expect.objectContaining({ type: 'SICK', days: 3 }),
    ]);
  });

  it('still refuses sickness during another kind of absence', async () => {
    await expect(sickness('TRAINING').run()).rejects.toThrow('Absence overlaps');
  });
});

describe('absence notes and days', () => {
  function request(input: { daySpan: number; type: 'SICK' | 'SPECIAL_LEAVE'; shift: boolean }) {
    const resolved = {
      assignment: { id: assignmentId },
      organizationUnitId: 'unit',
      supervisorId: null,
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      absence: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(async ({ data }) => ({ id: 'new', ...data })),
      },
      shiftAssignment: { findFirst: vi.fn().mockResolvedValue(input.shift ? { id: 's' } : null) },
      booking: { findFirst: vi.fn().mockResolvedValue(null) },
      workflowInstance: { create: vi.fn(async ({ data }) => ({ id: 'workflow', ...data })) },
      person: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const auditHelper = { appendAudit: vi.fn() };
    const approval = input.type === 'SPECIAL_LEAVE';
    const run = () =>
      writeAbsenceCreation(tx as never, {
        actorId: personId,
        parsed: {
          personId,
          type: input.type,
          startDate: '2026-10-10',
          endDate: '2026-10-10',
          note: 'secret',
          approverReason: 'family matter',
        },
        resolved: resolved as never,
        start: new Date('2026-10-10T00:00:00Z'),
        end: new Date('2026-10-10T00:00:00Z'),
        endExclusive: new Date('2026-10-11T00:00:00Z'),
        daySpan: input.daySpan,
        status: approval ? AbsenceStatus.REQUESTED : AbsenceStatus.APPROVED,
        requiresApproval: approval,
        assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
        assertClosingUnlocked: vi.fn(),
        workflowRuntimeService: {
          buildWorkflowAssignment: vi.fn().mockResolvedValue({ traversedApprovers: [] }),
        },
        auditHelper,
        notifications: { append: vi.fn() },
      });
    return { tx, run, auditHelper };
  }

  it('keeps the private note out of the workflow and the audit log', async () => {
    const f = request({ daySpan: 1, type: 'SPECIAL_LEAVE', shift: false });
    await f.run();
    expect(JSON.stringify(f.tx.workflowInstance.create.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(f.auditHelper.appendAudit.mock.calls)).not.toContain('secret');
    expect(f.tx.workflowInstance.create.mock.calls[0]![0].data.reason).toBe('family matter');
  });

  it('accepts sickness on a rostered day that is no working day', async () => {
    await expect(request({ daySpan: 0, type: 'SICK', shift: true }).run()).resolves.toBeDefined();
    await expect(request({ daySpan: 0, type: 'SICK', shift: false }).run()).rejects.toThrow(
      'no applicable working days',
    );
  });
});

describe('telling others about a sickness', () => {
  const report = async (actorId: string) => {
    const resolved = {
      assignment: { id: assignmentId },
      organizationUnitId: 'unit',
      supervisorId: 'lead',
    };
    const people = [
      { id: 'lead', role: 'TEAM_LEAD' },
      { id: 'hr', role: 'HR' },
    ].map((entry) => ({ ...entry, organizationUnitId: 'unit', employmentAssignments: [] }));
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      absence: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(async ({ data }) => ({ id: 'new', ...data })),
      },
      person: {
        findMany: vi.fn(async ({ where }) =>
          people.filter(
            (entry) =>
              (!where.id.in || where.id.in.includes(entry.id)) &&
              (!where.role.in || where.role.in.includes(entry.role)),
          ),
        ),
      },
    };
    const notifications = { append: vi.fn() };
    await writeAbsenceCreation(tx as never, {
      actorId,
      parsed: {
        personId,
        assignmentId,
        type: 'SICK',
        startDate: '2026-09-07',
        endDate: '2026-09-08',
        note: 'influenza',
      },
      resolved: resolved as never,
      start: new Date('2026-09-07T00:00:00Z'),
      end: new Date('2026-09-08T00:00:00Z'),
      endExclusive: new Date('2026-09-09T00:00:00Z'),
      daySpan: 2,
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
      assertClosingUnlocked: vi.fn(),
      workflowRuntimeService: { buildWorkflowAssignment: vi.fn() },
      auditHelper: { appendAudit: vi.fn() },
      notifications,
    });
    return notifications.append;
  };

  it('tells the supervisor and HR without saying why', async () => {
    const append = await report(personId);
    const sent = append.mock.calls[0]?.[1] as Array<{ recipientId: string }>;
    expect(sent.map((entry) => entry.recipientId)).toEqual(['lead', 'hr']);
    expect(JSON.stringify(sent)).not.toContain('influenza');
  });

  it('stays quiet when someone else records it', async () => {
    expect(await report('hr')).not.toHaveBeenCalled();
  });
});

describe('sickness of a person with two appointments', () => {
  it('is recorded for every appointment that runs in those days', async () => {
    const created: Array<Record<string, unknown>> = [];
    const day = (date: number) => new Date(Date.UTC(2026, 8, date));
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      person: { findMany: vi.fn().mockResolvedValue([]) },
      employmentAssignment: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: otherAssignmentId, employmentStartDate: null, employmentEndDate: null },
          ]),
      },
      employmentTerm: {
        findMany: vi.fn().mockResolvedValue([
          {
            organizationUnitId: 'institute',
            workingDays: [1, 2, 3, 4, 5],
            holidayCalendar: { holidayDates: [], region: 'DE-NW' },
            effectiveFrom: null,
            effectiveTo: null,
          },
        ]),
      },
      absence: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(async ({ data }) => {
          created.push(data);
          return { id: `new-${created.length}`, ...data };
        }),
      },
    };
    const assertDaysUnlocked = vi.fn();
    const resolved = { assignment: { id: assignmentId }, organizationUnitId: 'library' };

    await writeAbsenceCreation(tx as never, {
      actorId: personId,
      parsed: { personId, type: 'SICK', startDate: '2026-09-07', endDate: '2026-09-08' },
      resolved: resolved as never,
      start: day(7),
      end: day(8),
      endExclusive: day(9),
      daySpan: 2,
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
      assertClosingUnlocked: vi.fn(),
      assertDaysUnlocked,
      workflowRuntimeService: { buildWorkflowAssignment: vi.fn() },
      auditHelper: { appendAudit: vi.fn() },
      notifications: { append: vi.fn() },
    });

    expect(created.map((row) => [row.assignmentId, row.days])).toEqual([
      [assignmentId, 2],
      [otherAssignmentId, 2],
    ]);
    expect(assertDaysUnlocked).toHaveBeenCalledWith(tx, 'institute', day(7), day(8));
  });
});

describe('sickness and the other appointments', () => {
  const day = (date: number) => new Date(Date.UTC(2026, 8, date));
  const term = (extra: object) => ({
    organizationUnitId: 'institute',
    supervisorId: 'second-lead',
    workingDays: [1, 2, 3, 4, 5],
    holidayCalendar: { holidayDates: [], region: 'DE-NW' },
    effectiveFrom: null,
    effectiveTo: null,
    ...extra,
  });
  const report = async (terms: object[]) => {
    const created: Array<Record<string, unknown>> = [];
    const people = ['lead', 'second-lead', 'hr'].map((id) => ({
      id,
      role: id === 'hr' ? 'HR' : 'TEAM_LEAD',
      organizationUnitId: 'elsewhere',
      employmentAssignments: [],
    }));
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      person: {
        findMany: vi.fn(async ({ where }) =>
          people.filter(
            (entry) =>
              (!where.id.in || where.id.in.includes(entry.id)) &&
              (!where.role.in || where.role.in.includes(entry.role)),
          ),
        ),
      },
      employmentAssignment: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: otherAssignmentId, employmentStartDate: null, employmentEndDate: null },
          ]),
      },
      employmentTerm: { findMany: vi.fn().mockResolvedValue(terms) },
      absence: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(async ({ data }) => {
          created.push(data);
          return { id: `new-${created.length}`, ...data };
        }),
      },
    };
    const notifications = { append: vi.fn() };
    const resolved = {
      assignment: { id: assignmentId },
      organizationUnitId: 'library',
      supervisorId: 'lead',
    };
    await writeAbsenceCreation(tx as never, {
      actorId: personId,
      parsed: { personId, type: 'SICK', startDate: '2026-09-07', endDate: '2026-09-09' },
      resolved: resolved as never,
      start: day(7),
      end: day(9),
      endExclusive: day(10),
      daySpan: 3,
      status: AbsenceStatus.APPROVED,
      requiresApproval: false,
      assignmentHelper: { assertUnchanged: vi.fn().mockResolvedValue(resolved) },
      assertClosingUnlocked: vi.fn(),
      assertDaysUnlocked: vi.fn(),
      workflowRuntimeService: { buildWorkflowAssignment: vi.fn() },
      auditHelper: { appendAudit: vi.fn() },
      notifications,
    });
    const others = created.slice(1).map((row) => ({
      from: row.startDate,
      to: row.endDate,
      days: row.days,
    }));
    return { others, sent: notifications.append.mock.calls[0]?.[1] as object[] };
  };

  it('is recorded although another appointment has no terms for those days', async () => {
    const { others } = await report([]);
    expect(others).toEqual([]);
  });

  it('covers only the days the other appointment has terms for', async () => {
    const { others } = await report([term({ effectiveFrom: day(8) })]);
    expect(others).toEqual([{ from: day(8), to: day(9), days: 2 }]);
  });

  it('tells the lead of every appointment with an entry, each person once', async () => {
    const { sent } = await report([term({})]);
    expect(sent).toEqual([
      expect.objectContaining({ recipientId: 'lead', resourceId: 'new-1' }),
      expect.objectContaining({ recipientId: 'hr', resourceId: 'new-1' }),
      expect.objectContaining({ recipientId: 'second-lead', resourceId: 'new-2' }),
    ]);
  });
});
