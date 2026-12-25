import { ConflictException, ForbiddenException } from '@nestjs/common';
import { AbsenceStatus, ClosingStatus, Role, WorkflowStatus } from '@cueq/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { AbsenceChangeService } from './absence-change.service.js';
import { WorkflowAbsenceEffectsService } from './workflow-absence-effects.service.js';

const employee = 'c00000000000000000000001';
const hr = 'c00000000000000000000002';
const assignmentId = 'c00000000000000000000003';
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

const term = {
  organizationUnitId: 'unit',
  supervisorId: null,
  workingDays: [1, 2, 3, 4, 5],
  holidayCalendar: { holidayDates: [], region: 'DE-NW' },
  effectiveFrom: null,
  effectiveTo: null,
};

/** Leave from 21 December to 8 January, December locked. */
function fixture() {
  const absences: Array<Record<string, unknown>> = [
    {
      id: 'leave',
      personId: employee,
      assignmentId,
      type: 'ANNUAL_LEAVE',
      startDate: day('2026-12-21'),
      endDate: day('2027-01-08'),
      days: { toNumber: () => 13 },
      status: AbsenceStatus.APPROVED,
      note: null,
      createdAt: day('2026-11-01'),
      updatedAt: day('2026-11-01'),
    },
  ];
  const workflows: Array<Record<string, unknown>> = [
    {
      id: 'approval',
      status: WorkflowStatus.APPROVED,
      entityId: 'leave',
      entityType: 'Absence',
      assignmentId,
      requestPayload: { startDate: '2026-12-21', endDate: '2027-01-08' },
      decisionReason: null,
      delegationTrail: [],
      decidedAt: day('2026-11-02'),
    },
  ];
  const december = {
    id: 'december',
    status: ClosingStatus.EXPORTED,
    organizationUnitId: 'unit',
    periodStart: day('2026-12-01'),
    periodEnd: new Date('2026-12-31T23:59:59.000Z'),
    lockedAt: null,
    lockSource: null,
  };
  const row = (data: Record<string, unknown>) => ({
    ...data,
    days: { toNumber: () => data.days as number },
  });
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    closingPeriod: {
      findMany: vi.fn(async ({ where }) =>
        where.periodStart.lte >= december.periodStart && where.periodEnd.gte <= december.periodEnd
          ? [december]
          : [],
      ),
    },
    employmentTerm: { findMany: vi.fn(async () => [term]) },
    absence: {
      findUnique: vi.fn(async ({ where }) => absences.find((item) => item.id === where.id)),
      update: vi.fn(async ({ where, data }) => {
        const current = absences.find((item) => item.id === where.id)!;
        Object.assign(current, data.days === undefined ? data : row(data));
        return current;
      }),
      create: vi.fn(async ({ data }) => {
        const added = { ...row(data), id: 'added', createdAt: day('2027-01-05') };
        absences.push({ ...added, updatedAt: day('2027-01-05') });
        return absences.at(-1);
      }),
    },
    workflowInstance: {
      findMany: vi.fn(async ({ where }) =>
        workflows.filter((item) => item.entityId === where.entityId),
      ),
      create: vi.fn(async ({ data }) => {
        workflows.push({ id: `workflow-${workflows.length}`, ...data });
        return workflows.at(-1);
      }),
      update: vi.fn(async ({ where, data }) =>
        Object.assign(workflows.find((item) => item.id === where.id)!, data),
      ),
    },
  };
  const audit = { appendAudit: vi.fn() };
  const prisma = {
    absence: tx.absence,
    $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
  };
  const route = {
    status: WorkflowStatus.PENDING,
    approverId: 'lead',
    submittedAt: day('2026-12-01'),
    dueAt: null,
    escalationLevel: 0,
    delegationTrail: [],
  };
  const service = (actorId: string) =>
    new AbsenceChangeService(
      prisma as never,
      { personForUser: async () => ({ id: actorId }) } as never,
      {} as never,
      audit as never,
      new ClosingLockHelper(prisma as never, audit as never),
      { buildWorkflowAssignment: async () => route } as never,
      { append: vi.fn() } as never,
    );
  return { absences, workflows, tx, audit, service };
}

const user = (role: Role) => ({ subject: 's', email: 'a@example.test', role, claims: {} });
const iso = (value: unknown) => (value as Date).toISOString().slice(0, 10);

beforeEach(() => vi.useFakeTimers({ now: new Date('2027-01-05T09:00:00.000Z') }));
afterEach(() => vi.useRealTimers());

describe('changing an absence across a locked month', () => {
  it('ends the leave in the open month and keeps the approval', async () => {
    const f = fixture();
    const result = await f.service(hr).removeDays(user(Role.HR), 'leave', { from: '2027-01-05' });
    expect(result).toMatchObject({ endDate: '2027-01-04', status: 'APPROVED', days: 9 });
    expect(f.workflows[0]).toMatchObject({
      status: WorkflowStatus.APPROVED,
      decisionReason: 'absence changed by HR',
    });
  });

  it('refuses to take back a day of the locked month and records the attempt', async () => {
    const f = fixture();
    await expect(
      f.service(hr).removeDays(user(Role.HR), 'leave', { from: '2026-12-31' }),
    ).rejects.toThrow(ConflictException);
    expect(f.tx.absence.update).not.toHaveBeenCalled();
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_LOCK_BLOCKED' }),
      undefined,
    );
  });

  it('splits the leave when a range inside it is removed, both parts approved', async () => {
    const f = fixture();
    await f
      .service(hr)
      .removeDays(user(Role.HR), 'leave', { from: '2027-01-05', to: '2027-01-06' });
    expect(f.absences.map((a) => [iso(a.startDate), iso(a.endDate), a.status])).toEqual([
      ['2026-12-21', '2027-01-04', 'APPROVED'],
      ['2027-01-07', '2027-01-08', 'APPROVED'],
    ]);
    expect(f.workflows[1]).toMatchObject({ entityId: 'added', status: WorkflowStatus.APPROVED });
  });
});

describe('cancelling approved leave', () => {
  it('is refused to the employee once the leave has begun', async () => {
    const f = fixture();
    await expect(f.service(employee).cancel(user(Role.EMPLOYEE), 'leave')).rejects.toThrow(
      ForbiddenException,
    );
    expect(f.tx.absence.update).not.toHaveBeenCalled();
  });

  it('asks the approver while the leave is ahead, and applies the approval', async () => {
    vi.setSystemTime(new Date('2026-11-10T09:00:00.000Z'));
    const f = fixture();
    f.tx.closingPeriod.findMany.mockResolvedValue([]);
    const result = await f.service(employee).cancel(user(Role.EMPLOYEE), 'leave');
    expect(result).toMatchObject({ status: 'APPROVED', changeRequestId: 'workflow-1' });
    const request = f.workflows[1]!;
    expect(request.requestPayload).toMatchObject({ cancellation: true });

    request.status = WorkflowStatus.APPROVED;
    await new WorkflowAbsenceEffectsService(f.audit as never, {
      append: vi.fn(),
    }).applyWorkflowEffect({
      actorId: 'lead',
      action: 'APPROVE',
      decision: { ...request, type: 'LEAVE_REQUEST' } as never,
      tx: f.tx as never,
    });
    expect(f.absences[0]!.status).toBe(AbsenceStatus.CANCELLED);
    expect(f.workflows[0]!.status).toBe(WorkflowStatus.CANCELLED);
  });

  it('leaves the absence alone when the request is rejected or withdrawn', async () => {
    const f = fixture();
    const effects = new WorkflowAbsenceEffectsService(f.audit as never, { append: vi.fn() });
    for (const action of ['REJECT', 'CANCEL'] as const) {
      await effects.applyWorkflowEffect({
        actorId: 'lead',
        action,
        decision: {
          type: 'LEAVE_REQUEST',
          entityType: 'Absence',
          entityId: 'leave',
          assignmentId,
          requestPayload: {
            cancellation: true,
            removeFrom: '2027-01-07',
            removeTo: '2027-01-08',
          },
        } as never,
        tx: f.tx as never,
      });
    }
    expect(f.tx.absence.update).not.toHaveBeenCalled();
  });
});

describe('withdrawing a request that is still open', () => {
  it('works although its month is locked, because nothing was counted yet', async () => {
    const f = fixture();
    f.absences[0]!.status = AbsenceStatus.REQUESTED;
    await expect(f.service(employee).cancel(user(Role.EMPLOYEE), 'leave')).resolves.toMatchObject({
      status: 'CANCELLED',
    });
  });
});
