import { ForbiddenException } from '@nestjs/common';
import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AbsenceDomainService } from './absence-domain.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  other: 'c00000000000000000000002',
  absence: 'c00000000000000000000003',
};

function user(role: Role): AuthenticatedIdentity {
  return { subject: 's', email: 'a@example.test', role, claims: {} };
}

function service(absence: unknown = null) {
  const assignmentHelper = { selectAssignment: vi.fn() };
  const prisma = { absence: { findUnique: vi.fn().mockResolvedValue(absence) } };
  const svc = new AbsenceDomainService(
    prisma as never,
    { personForUser: vi.fn().mockResolvedValue({ id: ids.actor }) } as never,
    assignmentHelper as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { append: vi.fn() } as never,
  );
  return { svc, assignmentHelper };
}

describe('AbsenceDomainService', () => {
  it('rejects an HR user adjusting their own leave balance', async () => {
    const { svc, assignmentHelper } = service();
    await expect(
      svc.createLeaveAdjustment(user(Role.HR), {
        personId: ids.actor,
        year: 2026,
        deltaDays: 30,
        reason: 'Self-service adjustment',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(assignmentHelper.selectAssignment).not.toHaveBeenCalled();
  });

  it('enforces ownership for roles without the cross-person privilege on read by id', async () => {
    const { svc } = service({ id: ids.absence, personId: ids.other });
    await expect(svc.getAbsenceById(user(Role.SHIFT_PLANNER), ids.absence)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('returns the note only to the absence owner and HR', async () => {
    const row = {
      id: ids.absence,
      personId: ids.other,
      assignmentId: 'c00000000000000000000004',
      type: 'VACATION',
      startDate: new Date('2026-03-02T00:00:00.000Z'),
      endDate: new Date('2026-03-03T00:00:00.000Z'),
      days: { toNumber: () => 2 },
      status: 'APPROVED',
      note: 'private',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const { svc } = service(row);
    const read = async (role: Role) =>
      ((await svc.getAbsenceById(user(role), ids.absence)) as { note: string | null }).note;
    expect(await read(Role.ADMIN)).toBeNull();
    expect(await read(Role.HR)).toBe('private');

    const own = service({ ...row, personId: ids.actor });
    const ownResult = (await own.svc.getAbsenceById(user(Role.EMPLOYEE), ids.absence)) as {
      note: string | null;
    };
    expect(ownResult.note).toBe('private');
  });
});

const calendar = {
  holidayDates: [],
  region: 'DE-NW',
};
const unitTerm = (organizationUnitId: string, from: string | null, to: string | null) => ({
  organizationUnitId,
  effectiveFrom: from ? new Date(`${from}T00:00:00.000Z`) : null,
  effectiveTo: to ? new Date(`${to}T00:00:00.000Z`) : null,
});

function create(role: Role) {
  const assignmentHelper = {
    resolveInterval: vi.fn().mockResolvedValue({
      assignment: { id: 'assignment' },
      organizationUnitId: 'unit',
      supervisorId: 'lead',
      term: { workingDays: [1, 2, 3, 4, 5], holidayCalendar: calendar },
    }),
    assertUnchanged: vi.fn().mockResolvedValue({ assignment: { id: 'assignment' } }),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    absence: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(async ({ data }) => ({
        ...data,
        id: 'new',
        days: { toNumber: () => data.days },
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    },
    workflowInstance: { create: vi.fn(async ({ data }) => ({ id: 'workflow', ...data })) },
    employmentAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    shiftAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    person: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const route = vi.fn().mockResolvedValue({ traversedApprovers: [] });
  const svc = new AbsenceDomainService(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: ids.actor }) } as never,
    assignmentHelper as never,
    { appendAudit: vi.fn() } as never,
    {
      assertClosingPeriodUnlockedForRange: vi.fn(),
      assertClosingPeriodUnlockedForRangeInTransaction: vi.fn(),
    } as never,
    { buildWorkflowAssignment: route } as never,
    {} as never,
    { append: vi.fn() } as never,
  );
  const run = (type: string, startDate: string, endDate: string) =>
    svc.createAbsence(user(role), { personId: ids.actor, type, startDate, endDate });
  return { run, route, tx };
}

describe('self-service absences', () => {
  it('sends own parental leave to HR for approval', async () => {
    const f = create(Role.EMPLOYEE);
    await expect(f.run('PARENTAL', '2027-01-01', '2027-12-31')).resolves.toMatchObject({
      status: 'REQUESTED',
    });
    expect(f.route).toHaveBeenCalledWith(expect.objectContaining({ hrOnly: true }), f.tx);
    expect(f.tx.workflowInstance.create).toHaveBeenCalled();
  });

  it('limits how far back employees record sickness, but not HR', async () => {
    await expect(create(Role.EMPLOYEE).run('SICK', '2019-01-07', '2019-01-08')).rejects.toThrow(
      'recorded by HR',
    );
    await expect(create(Role.HR).run('SICK', '2019-01-07', '2019-01-08')).resolves.toBeDefined();
  });
});

describe('leave adjustments', () => {
  it('are posted although months of the year are closed or the hours changed', async () => {
    const assignment = { id: 'assignment', employmentStartDate: null, employmentEndDate: null };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      leaveAdjustment: { create: vi.fn(async ({ data }) => ({ id: 'adjustment', ...data })) },
    };
    const locked = vi.fn().mockRejectedValue(new Error('CLOSING_PERIOD_LOCKED'));
    const svc = new AbsenceDomainService(
      { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
      { personForUser: vi.fn().mockResolvedValue({ id: ids.actor }) } as never,
      {
        selectAssignment: vi.fn().mockResolvedValue(assignment),
        resolveInterval: vi.fn().mockRejectedValue(new Error('INCOMPATIBLE_TERMS')),
      } as never,
      { appendAudit: vi.fn() } as never,
      {
        assertClosingPeriodUnlockedForRange: locked,
        assertClosingPeriodUnlockedForRangeInTransaction: locked,
      } as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );
    await expect(
      svc.createLeaveAdjustment(user(Role.HR), {
        personId: ids.other,
        year: 2027,
        deltaDays: 5,
        reason: 'Severe disability leave',
      }),
    ).resolves.toMatchObject({ deltaDays: 5 });
  });
});

describe('team calendar', () => {
  const january = { start: '2027-01-01', end: '2027-01-31' };
  const absence = (unit: string, type: string, status: string) => ({
    id: `${unit}-${type}-${status}`,
    personId: ids.other,
    assignmentId: 'other',
    type,
    status,
    note: 'private',
    startDate: new Date('2027-01-11T00:00:00.000Z'),
    endDate: new Date('2027-01-20T00:00:00.000Z'),
    person: { firstName: 'Ada', lastName: 'Lovelace' },
    assignment: {
      employmentStartDate: null,
      employmentEndDate: null,
      terms: [unitTerm(unit, null, null)],
    },
  });

  function viewer(role: Role, terms: Array<ReturnType<typeof unitTerm>>, rows: unknown[]) {
    const findMany = vi.fn(async ({ where }) =>
      (rows as Array<{ status: string }>).filter((row) => where.status.in.includes(row.status)),
    );
    const svc = new AbsenceDomainService(
      {
        employmentAssignment: {
          findMany: vi
            .fn()
            .mockResolvedValue([{ employmentStartDate: null, employmentEndDate: null, terms }]),
        },
        absence: { findMany },
      } as never,
      {
        personForUser: vi.fn().mockResolvedValue({ id: ids.actor, organizationUnitId: 'a' }),
      } as never,
      {
        resolveInterval: vi.fn().mockRejectedValue(new Error('No eligible employment assignment.')),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );
    return () => svc.teamCalendar(user(role), january);
  }

  it('shows someone who joins in the range the absences from their first day on', async () => {
    const entries = await viewer(
      Role.EMPLOYEE,
      [unitTerm('a', '2027-01-15', null)],
      [absence('a', 'ANNUAL_LEAVE', 'APPROVED')],
    )();
    expect(entries).toEqual([
      expect.objectContaining({ startDate: '2027-01-15', endDate: '2027-01-20' }),
    ]);
  });

  it('does not cut an entry where only the hours change', async () => {
    const entries = await viewer(
      Role.EMPLOYEE,
      [unitTerm('a', null, '2027-01-15'), unitTerm('a', '2027-01-15', null)],
      [absence('a', 'ANNUAL_LEAVE', 'APPROVED')],
    )();
    expect(entries).toEqual([
      expect.objectContaining({ startDate: '2027-01-11', endDate: '2027-01-20' }),
    ]);
  });

  it('shows a lead types and pending requests of their own unit only', async () => {
    const rows = ['a', 'b'].flatMap((unit) => [
      absence(unit, 'SICK', 'APPROVED'),
      absence(unit, 'ANNUAL_LEAVE', 'REQUESTED'),
    ]);
    const entries = await viewer(
      Role.TEAM_LEAD,
      [unitTerm('a', null, null), unitTerm('b', null, null)],
      rows,
    )();
    expect(entries.map((entry) => [entry.id, 'type' in entry])).toEqual([
      ['a-SICK-APPROVED', true],
      ['a-ANNUAL_LEAVE-REQUESTED', true],
      ['b-SICK-APPROVED', false],
    ]);
  });
});

describe('own absence list', () => {
  function setup(rows: unknown[] = [], workflows: unknown[] = []) {
    const findMany = vi.fn().mockResolvedValue(rows);
    const selectAssignment = vi.fn().mockResolvedValue({ id: 'assignment' });
    const svc = new AbsenceDomainService(
      {
        absence: { findMany },
        workflowInstance: { findMany: vi.fn().mockResolvedValue(workflows) },
      } as never,
      { personForUser: vi.fn().mockResolvedValue({ id: ids.actor }) } as never,
      { selectAssignment } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
    );
    return { svc, findMany, selectAssignment };
  }

  it('includes absences that already run on the from date', async () => {
    const { svc, findMany, selectAssignment } = setup();
    await svc.listMyAbsences(user(Role.EMPLOYEE), { from: '2026-07-01' });
    expect(findMany.mock.calls[0]![0].where.endDate).toEqual({ gte: new Date('2026-07-01') });
    expect(selectAssignment).toHaveBeenCalledWith(ids.actor, undefined);
  });

  it('says when a request to take back days is waiting, not that the absence itself is', async () => {
    const at = new Date('2026-07-01');
    const row = (id: string) => ({
      id,
      startDate: at,
      endDate: at,
      days: { toNumber: () => 1 },
      createdAt: at,
      updatedAt: at,
    });
    const cancellation = { cancellation: true, removeFrom: '2026-07-01', removeTo: '2026-07-01' };
    const { svc } = setup(
      [row('granted'), row('asked')],
      [
        { id: 'take-back', entityId: 'granted', requestPayload: cancellation },
        { id: 'original', entityId: 'asked', requestPayload: { type: 'ANNUAL_LEAVE' } },
      ],
    );
    expect(await svc.listMyAbsences(user(Role.EMPLOYEE))).toMatchObject({
      items: [
        { id: 'granted', changeRequestId: 'take-back' },
        { id: 'asked', changeRequestId: undefined },
      ],
    });
  });
});
