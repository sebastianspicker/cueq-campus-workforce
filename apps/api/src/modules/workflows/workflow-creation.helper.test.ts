import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowCreationHelper } from './workflow-creation.helper.js';

const ids = {
  person: 'c00000000000000000000001',
  assignment: 'c00000000000000000000002',
  account: 'c00000000000000000000003',
  open: 'c00000000000000000000004',
};

function helperWith(
  existing: Array<{ id: string; status: string; requestPayload: unknown }>,
  role = 'EMPLOYEE',
  employment: { employmentStartDate?: Date; employmentEndDate?: Date } = {},
) {
  const appointment = { id: ids.assignment, ...employment };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    // No account exists yet: HR prepares them after the month.
    timeAccount: { findFirst: vi.fn().mockResolvedValue(null) },
    employmentAssignment: { findMany: vi.fn().mockResolvedValue([appointment]) },
    workflowInstance: {
      findMany: vi.fn().mockResolvedValue(existing),
      create: vi.fn(async ({ data }) => ({ id: 'created', ...data })),
    },
  };
  const runtime = {
    buildWorkflowAssignment: vi.fn(async () => ({
      status: 'PENDING',
      approverId: 'lead',
      dueAt: null,
      traversedApprovers: [],
    })),
  };
  const resolveInterval = vi.fn().mockResolvedValue({
    assignment: { id: ids.assignment },
    organizationUnitId: 'ou',
    supervisorId: null,
  });
  const helper = new WorkflowCreationHelper(
    { $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: ids.person }) } as never,
    { resolveInterval, selectAssignment: vi.fn().mockResolvedValue(appointment) } as never,
    { appendAudit: vi.fn() } as never,
    runtime as never,
    { append: vi.fn() },
    {} as never,
  );
  const file = (extra: object = {}) =>
    helper.createOvertimeApprovalWorkflow({ role } as never, { ...request, ...extra });
  return { file, tx, resolveInterval };
}

const request = {
  personId: ids.person,
  periodStart: '2026-10-01T00:00:00.000Z',
  periodEnd: '2026-10-31T23:59:59.000Z',
  overtimeHours: 2,
  reason: 'Exam supervision ran late',
};
const earlier = (status: string, periodEnd = '2026-10-15T00:00:00Z') => ({
  id: ids.open,
  status,
  requestPayload: { periodStart: '2026-10-01T00:00:00Z', periodEnd },
});

describe('overtime approval creation', () => {
  it('needs no time account, only the appointment and the period', async () => {
    const { file } = helperWith([]);
    await expect(file()).resolves.toMatchObject({
      entityType: 'EmploymentAssignment',
      entityId: ids.assignment,
      subjectPersonId: ids.person,
    });
  });

  it.each([
    [
      'starts',
      { employmentStartDate: new Date('2026-10-15') },
      { periodStart: '2026-10-15T00:00:00.000Z', periodEnd: '2026-10-31T23:59:59.000Z' },
    ],
    [
      'ends',
      { employmentEndDate: new Date('2026-10-15') },
      { periodStart: '2026-10-01T00:00:00.000Z', periodEnd: '2026-10-15T23:59:59.000Z' },
    ],
  ])('cuts the month to an appointment that %s inside it', async (_case, employment, period) => {
    const { file, resolveInterval } = helperWith([], 'EMPLOYEE', employment);

    await expect(file()).resolves.toMatchObject({ requestPayload: period });
    // Unit and approver are those of the last day, whatever changed before it.
    expect(resolveInterval).toHaveBeenCalledWith(
      ids.person,
      new Date(Date.parse(period.periodEnd) - 1),
      undefined,
      ids.assignment,
      expect.anything(),
    );
  });

  it('rejects a period longer than a month', async () => {
    const { file } = helperWith([]);
    await expect(file({ periodEnd: '2026-12-31T23:59:59.000Z' })).rejects.toThrow('one month');
  });

  it('rejects a second request while one overlapping the period is open', async () => {
    const { file, tx } = helperWith([earlier('PENDING')], 'HR');
    await expect(file({ supplement: true })).rejects.toMatchObject({
      response: { code: 'OVERTIME_APPROVAL_ALREADY_OPEN', workflowId: ids.open },
    });
    expect(tx.workflowInstance.create).not.toHaveBeenCalled();
  });

  it('adds to approved hours only when HR files it as a supplement', async () => {
    for (const [role, extra] of [
      ['EMPLOYEE', { supplement: true }],
      ['HR', {}],
    ] as const) {
      await expect(helperWith([earlier('APPROVED')], role).file(extra)).rejects.toMatchObject({
        response: { code: 'OVERTIME_ALREADY_APPROVED', workflowId: ids.open },
      });
    }
    await expect(
      helperWith([earlier('APPROVED')], 'HR').file({ supplement: true }),
    ).resolves.toMatchObject({ entityId: ids.assignment });
  });

  it('allows a period that only touches an earlier one', async () => {
    const { file } = helperWith([earlier('APPROVED', '2026-10-01T00:00:00Z')]);
    await expect(file()).resolves.toBeDefined();
  });
});

describe('booking correction for a locked month', () => {
  const booking = {
    id: ids.open,
    personId: ids.person,
    assignmentId: ids.assignment,
    timeTypeId: ids.account,
    startTime: new Date('2026-10-05T08:00:00.000Z'),
    endTime: new Date('2026-10-05T12:00:00.000Z'),
  };

  const file = async (
    locked: boolean,
    absences: object[] = [],
    endTime = '2026-10-05T13:00:00.000Z',
  ) => {
    const period = {
      periodStart: new Date('2026-10-01T00:00:00.000Z'),
      periodEnd: new Date('2026-10-31T23:59:59.000Z'),
      status: 'EXPORTED',
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      booking: { findUnique: vi.fn().mockResolvedValue(booking) },
      absence: { findMany: vi.fn().mockResolvedValue(absences) },
      workflowInstance: { create: vi.fn(async ({ data }) => ({ id: 'w', ...data })) },
    };
    const runtime = {
      buildWorkflowAssignment: vi.fn(async (_input: object) => ({
        status: 'PENDING',
        approverId: 'hr',
        dueAt: null,
        traversedApprovers: [],
      })),
    };
    const helper = new WorkflowCreationHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: ids.person }) } as never,
      {
        resolveInterval: async () => ({ organizationUnitId: 'ou', supervisorId: 'lead' }),
      } as never,
      { appendAudit: vi.fn() } as never,
      runtime as never,
      { append: vi.fn() },
      {
        lockedClosingPeriodsForRangesInTransaction: async (inputs: object[]) =>
          new Map(locked ? [[inputs[0], period]] : []),
      } as never,
    );
    const created = await helper.createBookingCorrection({ role: 'EMPLOYEE' } as never, {
      bookingId: ids.open,
      endTime,
      reason: 'Forgot to clock out in time',
    });
    return { created, input: runtime.buildWorkflowAssignment.mock.calls[0]?.[0] };
  };

  it('goes to HR and says which month is closed', async () => {
    const { created, input } = await file(true);
    expect(input).toMatchObject({ hrOnly: true });
    expect(created).toMatchObject({ lockedPeriod: { status: 'EXPORTED' } });
    // Kept with the request, so that escalation leaves it with HR.
    expect(created).toMatchObject({ requestPayload: { hrOnly: true } });
  });

  it('is refused at once when it reaches into a day of approved leave', async () => {
    const leave = { type: 'ANNUAL_LEAVE', assignmentId: booking.assignmentId };
    await expect(file(false, [leave], '2026-10-06T04:00:00.000Z')).rejects.toMatchObject({
      response: { code: 'ABSENCE_CONFLICT' },
    });
  });

  it('goes to the supervisor while the month is open', async () => {
    const { created, input } = await file(false);
    expect(input).toMatchObject({ hrOnly: false, preferredApproverId: 'lead' });
    expect(created).toMatchObject({ lockedPeriod: null });
  });
});

describe('asking for a missing booking', () => {
  const file = (
    extra: object = {},
    setup: { overlap?: unknown; locked?: boolean; leave?: boolean; inactive?: boolean } = {},
  ) => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      booking: { findFirst: vi.fn().mockResolvedValue(setup.overlap ?? null) },
      absence: {
        findMany: vi
          .fn()
          .mockResolvedValue(
            setup.leave ? [{ type: 'ANNUAL_LEAVE', assignmentId: ids.assignment }] : [],
          ),
      },
      timeType: { findUnique: vi.fn().mockResolvedValue({ isActive: !setup.inactive }) },
      workflowInstance: { create: vi.fn(async ({ data }) => ({ id: 'w', ...data })) },
    };
    const route = vi.fn(async (_input: object) => ({ status: 'PENDING', traversedApprovers: [] }));
    const helper = new WorkflowCreationHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: ids.person }) } as never,
      {
        resolveInterval: async () => ({
          assignment: { id: ids.assignment },
          organizationUnitId: 'ou',
          supervisorId: 'lead',
        }),
      } as never,
      { appendAudit: vi.fn() } as never,
      { buildWorkflowAssignment: route } as never,
      { append: vi.fn() },
      {
        lockedClosingPeriodsForRangesInTransaction: async () =>
          new Map(
            setup.locked
              ? [['p', { periodStart: new Date(0), periodEnd: new Date(1), status: 'REVIEW' }]]
              : [],
          ),
      } as never,
    );
    const result = helper.createMissingBooking({ role: 'EMPLOYEE' } as never, {
      timeTypeId: ids.account,
      startTime: '2026-03-05T08:00:00.000Z',
      endTime: '2026-03-05T12:00:00.000Z',
      reason: 'Forgot to clock in that morning',
      ...extra,
    });
    return { result, route };
  };

  it('goes to the supervisor with what is to be written', async () => {
    const { result, route } = file();
    await expect(result).resolves.toMatchObject({
      type: 'BOOKING_CORRECTION',
      entityType: 'EmploymentAssignment',
      entityId: ids.assignment,
      subjectPersonId: ids.person,
      requestPayload: { personId: ids.person, startTime: '2026-03-05T08:00:00.000Z' },
      lockedPeriod: null,
    });
    expect(route.mock.calls[0]?.[0]).toMatchObject({ preferredApproverId: 'lead', hrOnly: false });
  });

  it('goes to HR and names the month when that is locked', async () => {
    const { result, route } = file({}, { locked: true });
    await expect(result).resolves.toMatchObject({
      lockedPeriod: { status: 'REVIEW' },
      requestPayload: { hrOnly: true },
    });
    expect(route.mock.calls[0]?.[0]).toMatchObject({ hrOnly: true });
  });

  it('refuses a day of approved leave and a switched-off time type at once', async () => {
    await expect(file({}, { leave: true }).result).rejects.toMatchObject({
      response: { code: 'ABSENCE_CONFLICT' },
    });
    await expect(file({}, { inactive: true }).result).rejects.toMatchObject({
      response: { code: 'TIME_TYPE_INACTIVE' },
    });
  });

  it('refuses times that are booked, still to come, or of somebody else', async () => {
    await expect(file({}, { overlap: { id: ids.open } }).result).rejects.toMatchObject({
      response: { code: 'MISSING_BOOKING_OVERLAP', bookingId: ids.open },
    });
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await expect(
      file({ startTime: new Date().toISOString(), endTime: later }).result,
    ).rejects.toThrow('in the past');
    await expect(file({ personId: ids.open }).result).rejects.toMatchObject({ status: 403 });
  });
});

describe('asking a colleague to take a shift', () => {
  const file = (units: Record<string, string>) => {
    const shift = {
      id: ids.open,
      rosterId: 'roster',
      startTime: new Date('2099-03-02T06:00:00.000Z'),
      endTime: new Date('2099-03-02T14:00:00.000Z'),
      roster: { organizationUnitId: 'ou' },
      assignments: [{ personId: ids.person, assignmentId: ids.assignment }],
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      shift: { findUnique: vi.fn().mockResolvedValue(shift) },
      booking: { findFirst: vi.fn().mockResolvedValue(null) },
      employmentAssignment: {
        findMany: vi.fn().mockResolvedValue(Object.keys(units).map((id) => ({ id }))),
      },
      workflowInstance: { create: vi.fn(async ({ data }) => ({ id: 'w', ...data })) },
    };
    const employment = (id: string) => ({ assignment: { id }, organizationUnitId: units[id] });
    const helper = new WorkflowCreationHelper(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: async () => ({ id: ids.person }) } as never,
      {
        resolveInterval: async (personId: string, _from: Date, _to: Date, id?: string) => {
          if (personId === ids.person) return { organizationUnitId: 'ou' };
          if (!id) throw new ConflictException({ code: 'ASSIGNMENT_REQUIRED' });
          return employment(id);
        },
        resolveIntervals: async (intervals: Array<{ assignmentId: string }>) =>
          intervals.map(({ assignmentId }) => employment(assignmentId)),
      } as never,
      { appendAudit: vi.fn() } as never,
      {
        buildWorkflowAssignment: async () => ({ status: 'PENDING', traversedApprovers: [] }),
      } as never,
      { append: vi.fn() },
      {} as never,
    );
    return helper.createShiftSwapWorkflow({ role: 'EMPLOYEE' } as never, {
      shiftId: ids.open,
      fromPersonId: ids.person,
      toPersonId: ids.account,
      reason: 'Family appointment that day.',
    });
  };

  it("takes the colleague's appointment in the unit of the roster", async () => {
    await expect(file({ library: 'other', gate: 'ou' })).resolves.toMatchObject({
      requestPayload: { toAssignmentId: 'gate' },
    });
  });

  it('cannot choose between two appointments in that unit', async () => {
    await expect(file({ gate: 'ou', desk: 'ou' })).rejects.toMatchObject({
      response: { code: 'ASSIGNMENT_REQUIRED' },
    });
  });
});
