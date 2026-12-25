import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowStatus, WorkflowType } from '@cueq/database';
import { WorkflowInboxItemSchema, type WorkflowInboxQuery } from '@cueq/contracts';
import { getWorkflowDetail, listWorkflowInbox } from './workflow-runtime-query.js';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const [lead, employee, hr, row, absence, assignment] = [1, 2, 3, 4, 5, 6].map(id) as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const at = new Date('2026-10-01T08:00:00.000Z');

const leave = {
  id: row,
  type: WorkflowType.LEAVE_REQUEST,
  status: WorkflowStatus.PENDING,
  requesterId: employee,
  subjectPersonId: employee,
  assignmentId: assignment,
  approverId: lead,
  entityType: 'Absence',
  entityId: absence,
  reason: 'Family visit',
  decisionReason: null,
  requestPayload: { type: 'ANNUAL_LEAVE', startDate: '2026-11-02', endDate: '2026-11-04' },
  delegationTrail: [lead],
  submittedAt: at,
  dueAt: at,
  escalatedAt: null,
  escalationLevel: 0,
  decidedAt: null,
  createdAt: at,
  updatedAt: at,
};

function store(rows: unknown[] = [leave], audit: unknown[] = []) {
  const people = [
    { id: lead, firstName: 'Lea', lastName: 'Lead', role: Role.TEAM_LEAD },
    { id: employee, firstName: 'Emil', lastName: 'Employee', role: Role.EMPLOYEE },
    { id: hr, firstName: 'Hanna', lastName: 'Hr', role: Role.HR },
  ];
  return {
    workflowInstance: {
      findMany: vi.fn(async (_args: { where: unknown; orderBy?: unknown }) => rows),
      findUnique: vi.fn(async () => rows[0]),
    },
    person: {
      findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] } } }) =>
        where.id ? people.filter((person) => where.id?.in.includes(person.id)) : [{ id: hr }],
      ),
    },
    auditEntry: { findMany: vi.fn(async () => audit) },
    absence: { findMany: vi.fn(async () => [{ id: absence, days: 3 }]) },
    employmentTerm: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  };
}

const actor = (personId: string, role: Role) => ({ id: personId, role, organizationUnitId: 'u' });

async function list(query: Partial<WorkflowInboxQuery>, who = actor(hr, Role.HR), db = store()) {
  const page = await listWorkflowInbox(db as never, who, { limit: 50, ...query } as never);
  const calls = db.workflowInstance.findMany.mock.calls.map(([args]) => args);
  // Besides the list there are lookups of escalated requests, which are not sorted.
  const listed = calls.find((args) => args.orderBy);
  return { page, where: JSON.stringify(listed?.where), orderBy: listed?.orderBy, calls };
}

describe('workflow inbox scopes', () => {
  it('lists what waits for the actor: open, theirs to decide, the most urgent first', async () => {
    const { where, orderBy } = await list({ scope: 'ASSIGNED' });
    expect(where).toContain(`"approverId":"${hr}"`);
    expect(where).toContain('{"in":["PENDING","ESCALATED"]}');
    expect(where).toContain(`"requesterId":{"not":"${hr}"}`);
    expect(where).toContain(`"subjectPersonId":{"not":"${hr}"}`);
    expect(orderBy).toEqual([{ dueAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]);
  });

  it('lists what waits for HR: escalated, unassigned or held by HR', async () => {
    const { where } = await list({ scope: 'HR' });
    expect(where).toContain('"status":"ESCALATED"');
    expect(where).toContain('"approverId":null');
    expect(where).toContain(`"approverId":{"in":["${hr}"]}`);
    expect(where).toContain(`"requesterId":{"not":"${hr}"}`);
  });

  it('keeps the HR queue and the whole list to HR and admin', async () => {
    for (const scope of ['HR', 'ALL'] as const) {
      await expect(list({ scope }, actor(lead, Role.TEAM_LEAD))).rejects.toThrow('HR');
    }
  });

  it('lists own requests including those filed by someone else, newest first', async () => {
    const { where, orderBy } = await list({ scope: 'MINE' }, actor(employee, Role.EMPLOYEE));
    expect(where).toContain(`{"subjectPersonId":"${employee}"}`);
    expect(where).not.toContain('approverId');
    expect(orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });
});

describe('requests one may decide without holding them in an approver role', () => {
  const escalation = {
    entityId: row,
    action: 'WORKFLOW_ESCALATED',
    actorId: 'system:workflow-escalation',
    timestamp: at,
    before: { approverId: lead },
    after: { approverId: hr },
  };
  const escalated = {
    ...leave,
    status: WorkflowStatus.ESCALATED,
    approverId: hr,
    delegationTrail: [lead, hr],
  };

  it('keeps an escalated request in the list of the approver it was taken from', async () => {
    const { page, where, calls } = await list(
      { scope: 'ASSIGNED' },
      actor(lead, Role.TEAM_LEAD),
      store([escalated], [escalation]),
    );
    expect(JSON.stringify(calls[0])).toContain(`"array_contains":["${lead}"]`);
    expect(where).toContain(`{"id":{"in":["${row}"]}}`);
    expect(page.items[0]).toMatchObject({
      reason: 'Family visit',
      availableActions: ['APPROVE', 'REJECT'],
    });
  });

  it('offers nothing to somebody who had handed the request on before', async () => {
    const other = { ...escalation, before: { approverId: id(9) } };
    const { page } = await list(
      { scope: 'ASSIGNED' },
      actor(lead, Role.TEAM_LEAD),
      store([escalated], [other]),
    );
    expect(page.items[0]).toMatchObject({ reason: null, availableActions: [] });
  });

  it('asks for the supervisor only where the role is missing', async () => {
    const supervisor = actor(id(8), Role.EMPLOYEE);
    const db = store([{ ...leave, approverId: supervisor.id }]);
    db.employmentTerm.findMany.mockResolvedValue([{ assignmentId: assignment }]);
    const { page } = await list({ scope: 'ASSIGNED' }, supervisor, db);
    expect(page.items[0]?.availableActions).toEqual(['APPROVE', 'REJECT']);

    const plain = store();
    await list({ scope: 'ASSIGNED' }, actor(lead, Role.TEAM_LEAD), plain);
    expect(plain.employmentTerm.findMany).not.toHaveBeenCalled();
  });
});

describe('what an approver reads', () => {
  it('carries names, the facts of the request and its stations, not the raw payload', async () => {
    const audit = [
      {
        entityId: row,
        action: 'WORKFLOW_ESCALATED',
        actorId: 'system:workflow-escalation',
        timestamp: new Date('2026-10-03T08:00:00.000Z'),
        before: { approverId: lead },
        after: { approverId: hr },
      },
    ];
    const db = store([{ ...leave, approverId: hr }], audit);
    const detail = await getWorkflowDetail(db as never, actor(hr, Role.HR), row);
    const item = WorkflowInboxItemSchema.parse(JSON.parse(JSON.stringify(detail)));

    expect(item).toMatchObject({
      requesterName: 'Emil Employee',
      subjectName: 'Emil Employee',
      approverName: 'Hanna Hr',
      facts: {
        type: 'LEAVE_REQUEST',
        absenceType: 'ANNUAL_LEAVE',
        startDate: '2026-11-02',
        endDate: '2026-11-04',
        days: 3,
        takesDaysBack: null,
      },
      history: [
        { step: 'SUBMITTED', personName: 'Emil Employee' },
        { step: 'HANDED_OVER', personName: 'Hanna Hr' },
      ],
    });
    expect(detail).not.toHaveProperty('requestPayload');
  });
});
