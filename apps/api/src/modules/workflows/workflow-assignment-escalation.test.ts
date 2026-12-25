import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowStatus, WorkflowType } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { escalateOverdueWorkflows } from './workflow-assignment-escalation.js';

const inbox = { append: vi.fn() };

describe('workflow escalation scanning', () => {
  it('reads overdue candidates in bounded keyset pages and retains fresh per-item checks', async () => {
    const dueAt = new Date('2026-09-01T00:00:00.000Z');
    const candidates = Array.from({ length: 205 }, (_, index) => ({
      id: `workflow-${String(index).padStart(3, '0')}`,
      type: WorkflowType.LEAVE_REQUEST,
      status: WorkflowStatus.PENDING,
      dueAt,
      escalationLevel: 0,
    }));
    let offset = 0;
    const findMany = vi.fn(async (_args: unknown) => {
      const page = candidates.slice(offset, offset + 100);
      offset += page.length;
      return page;
    });
    const findUnique = vi.fn(async () => null);
    const prisma = {
      workflowInstance: { findMany },
      workflowPolicy: { findMany: vi.fn(async () => []) },
      $transaction: async <T>(operation: (tx: unknown) => Promise<T>) =>
        operation({
          $queryRaw: async () => [{ acquired: true }],
          workflowInstance: { findUnique },
        }),
    } as unknown as Pick<PrismaService, '$transaction' | 'workflowInstance' | 'workflowPolicy'>;

    await expect(
      escalateOverdueWorkflows(
        prisma,
        { appendAudit: vi.fn() },
        new Date('2026-09-02T00:00:00Z'),
        inbox,
      ),
    ).resolves.toEqual({ escalated: 0, skipped: 0 });

    expect(findMany).toHaveBeenCalledTimes(3);
    expect(findMany.mock.calls[0]?.[0]).toMatchObject({
      orderBy: [{ dueAt: 'asc' }, { id: 'asc' }],
      select: { id: true, type: true, status: true, dueAt: true, escalationLevel: true },
      take: 100,
    });
    expect(findMany.mock.calls[1]?.[0]).toMatchObject({
      where: { OR: [{ dueAt: { gt: dueAt } }, { dueAt, id: { gt: 'workflow-099' } }] },
    });
    expect(findUnique).toHaveBeenCalledTimes(205);
  });
});

type FakeWorkflow = {
  id: string;
  type: WorkflowType;
  status: WorkflowStatus;
  requesterId: string;
  assignmentId?: string;
  approverId: string | null;
  escalationLevel: number;
  delegationTrail: string[];
  submittedAt: Date;
  createdAt: Date;
  dueAt: Date;
  entityId?: string;
  requestPayload?: Record<string, unknown>;
};

const people = [
  { id: 'requester', role: Role.EMPLOYEE },
  { id: 'hr', role: Role.HR },
  { id: 'hr-2', role: Role.HR },
  { id: 'admin', role: Role.ADMIN },
  { id: 'lead-a', role: Role.TEAM_LEAD },
  { id: 'lead-b', role: Role.TEAM_LEAD, organizationUnitId: 'unit-b' },
].map((person) => ({ organizationUnitId: 'unit-a', ...person, employmentAssignments: [] }));

function escalationHarness(
  workflows: FakeWorkflow[],
  roles: Role[] = [Role.HR, Role.ADMIN],
  rules: Array<{ delegatorId: string; delegateId: string }> = [],
) {
  const rows = new Map(workflows.map((row) => [row.id, row]));
  const policy = {
    escalationDeadlineHours: 48,
    escalationRoles: roles,
    maxDelegationDepth: 5,
  };
  const tx = {
    $queryRaw: vi.fn(async () => [{ acquired: true }]),
    workflowPolicy: { findFirst: vi.fn(async () => policy) },
    person: {
      findMany: vi.fn(
        async ({ where }: { where: { id: { in?: string[] }; role: { in?: Role[] } } }) =>
          people.filter(
            (entry) =>
              (!where.id.in || where.id.in.includes(entry.id)) &&
              (!where.role.in || where.role.in.includes(entry.role)),
          ),
      ),
    },
    employmentTerm: {
      findFirst: vi.fn(async () => ({
        organizationUnitId: 'unit-b',
        holidayCalendar: { holidayDates: [], region: 'DE-NW' },
      })),
    },
    workflowDelegationRule: {
      findMany: vi.fn(async ({ where }: { where: { delegatorId: string } }) =>
        rules.filter((rule) => rule.delegatorId === where.delegatorId),
      ),
    },
    absence: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        type: where.id === 'parental' ? 'PARENTAL' : 'ANNUAL_LEAVE',
      })),
    },
    workflowInstance: {
      // A copy, as a database would return, so that the write does not change what was read.
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; status: WorkflowStatus };
          data: object;
        }) => {
          const row = rows.get(where.id);
          if (!row || row.status !== where.status) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        },
      ),
    },
  };
  const prisma = {
    $transaction: vi.fn(async <T>(operation: (client: unknown) => Promise<T>) => operation(tx)),
    workflowPolicy: {
      findMany: vi.fn(async () => [{ type: WorkflowType.LEAVE_REQUEST, ...policy }]),
    },
    workflowInstance: {
      findMany: vi.fn(async () =>
        [...rows.values()].filter(
          (row) =>
            (row.status === WorkflowStatus.PENDING || row.status === WorkflowStatus.ESCALATED) &&
            row.dueAt <= clock.now,
        ),
      ),
    },
  } as unknown as Pick<PrismaService, '$transaction' | 'workflowInstance' | 'workflowPolicy'>;
  const clock = { now: new Date('2026-09-10T00:00:00Z') };
  return { rows, prisma, tx, clock };
}

function pendingWorkflow(id: string, overrides: Partial<FakeWorkflow> = {}): FakeWorkflow {
  return {
    id,
    type: WorkflowType.LEAVE_REQUEST,
    status: WorkflowStatus.PENDING,
    requesterId: 'requester',
    approverId: 'lead',
    escalationLevel: 0,
    delegationTrail: ['lead'],
    submittedAt: new Date('2026-09-01T00:00:00Z'),
    createdAt: new Date('2026-09-01T00:00:00Z'),
    dueAt: new Date('2026-09-03T00:00:00Z'),
    ...overrides,
  };
}

describe('workflow escalation levels', () => {
  it('reaches the second role once and then stops', async () => {
    const { rows, prisma, clock } = escalationHarness([pendingWorkflow('w1')]);
    const audit = { appendAudit: vi.fn() };

    await expect(escalateOverdueWorkflows(prisma, audit, clock.now, inbox)).resolves.toEqual({
      escalated: 1,
      skipped: 0,
    });
    const row = rows.get('w1');
    expect(row).toMatchObject({ status: 'ESCALATED', escalationLevel: 1, approverId: 'hr' });
    // Thursday 02:00 in Berlin plus two working days, over the weekend, is Monday 02:00.
    expect(row?.dueAt).toEqual(new Date('2026-09-14T00:00:00Z'));

    clock.now = new Date(clock.now.getTime() + 7 * 24 * 3_600_000);
    await expect(escalateOverdueWorkflows(prisma, audit, clock.now, inbox)).resolves.toMatchObject({
      escalated: 1,
    });
    expect(rows.get('w1')).toMatchObject({ escalationLevel: 2, approverId: 'admin' });

    clock.now = new Date(clock.now.getTime() + 7 * 24 * 3_600_000);
    await expect(escalateOverdueWorkflows(prisma, audit, clock.now, inbox)).resolves.toMatchObject({
      escalated: 0,
    });
    expect(rows.get('w1')?.escalationLevel).toBe(2);
  });

  it('takes the unit of the appointment the request belongs to', async () => {
    const { rows, prisma, clock } = escalationHarness(
      [pendingWorkflow('w1', { assignmentId: 'appointment-b' }), pendingWorkflow('w2')],
      [Role.TEAM_LEAD],
    );

    await escalateOverdueWorkflows(prisma, { appendAudit: vi.fn() }, clock.now, inbox);

    expect(rows.get('w1')?.approverId).toBe('lead-b');
    // Without an appointment the requester's own unit counts.
    expect(rows.get('w2')?.approverId).toBe('lead-a');
  });

  it('skips ESCALATED items at the last level without opening a transaction', async () => {
    const { prisma } = escalationHarness([
      pendingWorkflow('w1', { status: WorkflowStatus.ESCALATED, escalationLevel: 2 }),
    ]);
    await expect(
      escalateOverdueWorkflows(
        prisma,
        { appendAudit: vi.fn() },
        new Date('2026-09-10T00:00:00Z'),
        inbox,
      ),
    ).resolves.toEqual({ escalated: 0, skipped: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('skips a candidate that throws and still escalates the next one', async () => {
    const { rows, prisma } = escalationHarness([
      pendingWorkflow('w1'),
      pendingWorkflow('w2'),
      pendingWorkflow('w3'),
    ]);
    const audit = {
      appendAudit: vi.fn(async (entry: { entityId: string }) => {
        if (entry.entityId === 'w2') throw new Error('storage');
      }),
    };

    await expect(
      escalateOverdueWorkflows(prisma, audit, new Date('2026-09-10T00:00:00Z'), inbox),
    ).resolves.toEqual({ escalated: 2, skipped: 1 });
    expect(rows.get('w3')?.status).toBe('ESCALATED');
  });
});

describe('who an escalation reaches', () => {
  const run = async (overrides: Partial<FakeWorkflow> & { subjectPersonId?: string }) => {
    const { rows, prisma, clock } = escalationHarness([pendingWorkflow('w1', overrides)]);
    await escalateOverdueWorkflows(prisma, { appendAudit: vi.fn() }, clock.now, inbox);
    return rows.get('w1')?.approverId;
  };

  it('moves to someone else when the person holding it has the target role', async () => {
    // "hr" is the oldest HR person and already holds it, so the second one is next.
    await expect(run({ approverId: 'hr' })).resolves.toBe('hr-2');
  });

  it('skips the person the request is about', async () => {
    await expect(run({ subjectPersonId: 'hr' })).resolves.toBe('hr-2');
  });
});

describe('escalation and the people it reaches', () => {
  const now = new Date('2026-09-10T00:00:00Z');

  it('follows the substitute of the HR person it reaches', async () => {
    const { rows, prisma } = escalationHarness([pendingWorkflow('w1')], undefined, [
      { delegatorId: 'hr', delegateId: 'hr-2' },
    ]);
    await escalateOverdueWorkflows(prisma, { appendAudit: vi.fn() }, now, inbox);
    expect(rows.get('w1')?.approverId).toBe('hr-2');
  });

  it('tells the new approver, and records that nobody did it', async () => {
    const { prisma } = escalationHarness([pendingWorkflow('w1')]);
    const audit = { appendAudit: vi.fn() };
    const notifications = { append: vi.fn() };
    await escalateOverdueWorkflows(prisma, audit, now, notifications);
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'system:workflow-escalation', automatic: true }),
      expect.anything(),
    );
    expect(notifications.append).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        recipientId: 'hr',
        resourceType: 'WorkflowInstance',
        resourceId: 'w1',
        messageCode: 'WORKFLOW_ASSIGNED',
      }),
    ]);
  });

  it('does not leave a request with someone who has left when it finds nobody else', async () => {
    const { rows, prisma } = escalationHarness(
      [pendingWorkflow('w1', { approverId: 'gone', delegationTrail: ['gone'] })],
      [Role.SHIFT_PLANNER],
    );
    await escalateOverdueWorkflows(prisma, { appendAudit: vi.fn() }, now, inbox);
    expect(rows.get('w1')?.approverId).toBeNull();
  });
});

describe('requests that only HR decides', () => {
  const run = async (overrides: Partial<FakeWorkflow>, roles: Role[]) => {
    const { rows, prisma, clock } = escalationHarness(
      [pendingWorkflow('w1', { approverId: 'hr', ...overrides })],
      roles,
    );
    await escalateOverdueWorkflows(prisma, { appendAudit: vi.fn() }, clock.now, inbox);
    return rows.get('w1')?.approverId;
  };

  it('never moves parental leave to a team lead', async () => {
    await expect(run({ entityId: 'parental' }, [Role.TEAM_LEAD])).resolves.toBe('hr-2');
    await expect(run({ entityId: 'annual' }, [Role.TEAM_LEAD])).resolves.toBe('lead-a');
  });

  it('never moves a change to a locked month to a team lead', async () => {
    const locked = { type: WorkflowType.BOOKING_CORRECTION, requestPayload: { hrOnly: true } };
    await expect(run(locked, [Role.TEAM_LEAD, Role.ADMIN])).resolves.toBe('admin');
  });
});
