import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowType } from '@cueq/database';
import type { Prisma } from '@cueq/database';
import type { currentStaffWhere } from '../../application/authorization/current-staff.js';
import { buildWorkflowAssignmentInTransaction } from './workflow-assignment-routing.js';

type FakePerson = {
  id: string;
  role: Role;
  organizationUnitId: string;
  createdAt: number;
  employmentEndDate: Date | null;
  /** Unit of the current term; without it the person has no appointment. */
  termUnit?: string;
};

const PAST = new Date('2020-01-01T00:00:00Z');

function person(id: string, role: Role, unit: string, extra: Partial<FakePerson> = {}): FakePerson {
  return {
    id,
    role,
    organizationUnitId: unit,
    createdAt: Number(id.replace(/\D/g, '')) || 0,
    employmentEndDate: null,
    ...extra,
  };
}

type PeopleWhere = {
  id?: { in?: string[]; not?: string };
  role?: { in?: Role[] };
  AND?: [ReturnType<typeof currentStaffWhere>, unknown];
};

/** The calendar day that the filter for current staff compares with, the same in each place. */
function today(where: PeopleWhere): Date {
  const [day] = JSON.stringify(where.AND?.[0]).match(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/) ?? [];
  return new Date(day ?? Number.NaN);
}

type Rule = { delegatorId: string; delegateId: string };

function fakeTx(people: FakePerson[], rules: Rule[] = []) {
  const policy = {
    id: 'policy-1',
    type: WorkflowType.LEAVE_REQUEST,
    escalationDeadlineHours: 48,
    escalationRoles: [Role.HR, Role.ADMIN],
    maxDelegationDepth: 5,
    activeFrom: new Date('2026-01-01T00:00:00Z'),
    activeTo: null,
  };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    workflowPolicy: { findFirst: vi.fn(async () => policy) },
    workflowDelegationRule: {
      findMany: vi.fn(async ({ where }: { where: { delegatorId: string } }) =>
        rules
          .filter((rule) => rule.delegatorId === where.delegatorId)
          .map((rule) => ({ ...rule, activeFrom: PAST, activeTo: null })),
      ),
    },
    employmentTerm: { findFirst: vi.fn(async () => null) },
    person: {
      // Applies the id, role and end-date filters; the unit is for the code under test to decide.
      findMany: vi.fn(async ({ where }: { where: PeopleWhere }) =>
        people
          .filter(
            (entry) =>
              (!where.id?.in || where.id.in.includes(entry.id)) &&
              entry.id !== where.id?.not &&
              (!where.role?.in || where.role.in.includes(entry.role)) &&
              (!entry.employmentEndDate || entry.employmentEndDate >= today(where)),
          )
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((entry) => ({
            ...entry,
            employmentAssignments: entry.termUnit
              ? [
                  {
                    employmentStartDate: null,
                    employmentEndDate: null,
                    terms: [{ organizationUnitId: entry.termUnit }],
                  },
                ]
              : [],
          })),
      ),
    },
  };
  return tx;
}

/** Lead "a" is the supervisor; every other listed person leads the same unit. */
async function route(
  rules: Rule[],
  options: { maxDelegationDepth?: number; hrOnly?: boolean; requestedAt?: Date } = {},
) {
  const people = [
    person('p1', Role.EMPLOYEE, 'unit-a'),
    person('a', Role.TEAM_LEAD, 'unit-a'),
    person('b', Role.TEAM_LEAD, 'unit-a'),
    person('c', Role.TEAM_LEAD, 'unit-a'),
    person('hr', Role.HR, 'unit-a'),
    person('hr2', Role.HR, 'unit-a'),
  ];
  const tx = fakeTx(people, rules);
  if (options.maxDelegationDepth !== undefined) {
    const policy = await tx.workflowPolicy.findFirst();
    tx.workflowPolicy.findFirst.mockResolvedValue({
      ...policy,
      maxDelegationDepth: options.maxDelegationDepth,
    });
  }
  return buildWorkflowAssignmentInTransaction(tx as unknown as Prisma.TransactionClient, {
    type: WorkflowType.LEAVE_REQUEST,
    requesterId: 'p1',
    requesterOrganizationUnitId: 'unit-a',
    preferredApproverId: 'a',
    hrOnly: options.hrOnly,
    requestedAt: options.requestedAt,
  });
}

const rule = (delegatorId: string, delegateId: string) => ({ delegatorId, delegateId });

describe('substitute rules', () => {
  it('follows a chain to the person who has no substitute', async () => {
    await expect(route([rule('a', 'b'), rule('b', 'c')])).resolves.toMatchObject({
      approverId: 'c',
      traversedApprovers: ['a', 'b', 'c'],
    });
  });

  it('counts hand-overs, so a depth of one allows one', async () => {
    await expect(
      route([rule('a', 'b'), rule('b', 'c')], { maxDelegationDepth: 1 }),
    ).resolves.toMatchObject({ approverId: 'b' });
  });

  it('keeps the last person before a circle', async () => {
    await expect(route([rule('a', 'b'), rule('b', 'a')])).resolves.toMatchObject({
      approverId: 'b',
    });
  });

  it('passes an HR-only request on within HR, never to a lead', async () => {
    await expect(route([rule('hr', 'hr2')], { hrOnly: true })).resolves.toMatchObject({
      approverId: 'hr2',
    });
    await expect(route([rule('hr', 'b')], { hrOnly: true })).resolves.toMatchObject({
      approverId: 'hr',
    });
  });
});

describe('the deadline', () => {
  it('counts working days only: Friday afternoon plus 48 hours is Tuesday afternoon', async () => {
    // Friday 18 December 2026, 16:00 in Berlin.
    const result = await route([], { requestedAt: new Date('2026-12-18T15:00:00Z') });
    expect(result.dueAt).toEqual(new Date('2026-12-22T15:00:00Z'));
  });
});

async function approverFor(
  people: FakePerson[],
  overrides: { preferredApproverId?: string; type?: WorkflowType } = {},
) {
  const tx = fakeTx(people);
  const result = await buildWorkflowAssignmentInTransaction(
    tx as unknown as Prisma.TransactionClient,
    {
      type: overrides.type ?? WorkflowType.LEAVE_REQUEST,
      requesterId: 'p1',
      requesterOrganizationUnitId: 'unit-a',
      preferredApproverId: overrides.preferredApproverId,
    },
  );
  return { approverId: result.approverId, tx };
}

describe('workflow approver routing', () => {
  const requesterLead = person('p1', Role.TEAM_LEAD, 'unit-a');

  it('routes a unit without another team lead to HR in the unit, not a foreign lead', async () => {
    const people = [
      requesterLead,
      person('p2', Role.TEAM_LEAD, 'unit-b'),
      person('p3', Role.HR, 'unit-a'),
    ];
    expect((await approverFor(people)).approverId).toBe('p3');
  });

  it('falls back to global HR when the unit has no other approver', async () => {
    const people = [
      requesterLead,
      person('p2', Role.TEAM_LEAD, 'unit-b'),
      person('p4', Role.HR, 'unit-c'),
    ];
    expect((await approverFor(people)).approverId).toBe('p4');
  });

  it('never routes to the requester, even as the preferred approver', async () => {
    const people = [requesterLead, person('p5', Role.TEAM_LEAD, 'unit-a')];
    expect((await approverFor(people, { preferredApproverId: 'p1' })).approverId).toBe('p5');
  });

  it.each([
    [WorkflowType.LEAVE_REQUEST, 'p6'],
    [WorkflowType.BOOKING_CORRECTION, 'p6'],
    [WorkflowType.OVERTIME_APPROVAL, 'p6'],
    [WorkflowType.SHIFT_SWAP, 'p7'],
    [WorkflowType.POST_CLOSE_CORRECTION, 'p8'],
  ])(
    'sends %s to a supervisor without a role only where that is enough',
    async (type, expected) => {
      const people = [
        person('p1', Role.EMPLOYEE, 'unit-a'),
        person('p6', Role.EMPLOYEE, 'unit-a'),
        person('p7', Role.SHIFT_PLANNER, 'unit-a'),
        person('p8', Role.HR, 'unit-a'),
      ];
      expect((await approverFor(people, { preferredApproverId: 'p6', type })).approverId).toBe(
        expected,
      );
    },
  );

  it('skips team leads whose employment has ended', async () => {
    const people = [
      person('p1', Role.EMPLOYEE, 'unit-a'),
      person('p8', Role.TEAM_LEAD, 'unit-a', { employmentEndDate: PAST }),
      person('p9', Role.HR, 'unit-a'),
    ];
    expect((await approverFor(people)).approverId).toBe('p9');
  });

  it('routes to the lead whose appointment is in the unit, not the one the record names', async () => {
    const people = [
      person('p1', Role.EMPLOYEE, 'unit-a'),
      person('p2', Role.TEAM_LEAD, 'unit-a', { termUnit: 'unit-b' }),
      person('p3', Role.TEAM_LEAD, 'unit-b', { termUnit: 'unit-a' }),
    ];
    expect((await approverFor(people)).approverId).toBe('p3');
  });

  it('ignores a preferred approver who has left', async () => {
    const people = [
      person('p1', Role.EMPLOYEE, 'unit-a'),
      person('p6', Role.TEAM_LEAD, 'unit-a', { employmentEndDate: PAST }),
      person('p7', Role.TEAM_LEAD, 'unit-a'),
    ];
    expect((await approverFor(people, { preferredApproverId: 'p6' })).approverId).toBe('p7');
  });

  it('keeps an approver on their inclusive last employment day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-10T15:00:00Z'));
    try {
      const lastDay = new Date('2026-09-10T00:00:00Z');
      const people = [
        requesterLead,
        person('p10', Role.TEAM_LEAD, 'unit-a', { employmentEndDate: lastDay }),
      ];
      expect((await approverFor(people)).approverId).toBe('p10');
      expect((await approverFor(people, { preferredApproverId: 'p10' })).approverId).toBe('p10');
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a blocking shared advisory lock, never the try-lock', async () => {
    const { tx } = await approverFor([requesterLead, person('p3', Role.HR, 'unit-a')]);
    const sql = (tx.$queryRaw.mock.calls as unknown as Array<[TemplateStringsArray]>)
      .map(([strings]) => strings.join('?'))
      .join('\n');
    expect(sql).toContain('pg_advisory_xact_lock_shared');
    expect(sql).not.toContain('try');
  });

  it('never routes to the person the request is about, although HR filed it', async () => {
    const people = [
      person('p1', Role.HR, 'unit-c'),
      person('p2', Role.TEAM_LEAD, 'unit-a'),
      person('p3', Role.TEAM_LEAD, 'unit-a'),
    ];
    const result = await buildWorkflowAssignmentInTransaction(
      fakeTx(people) as unknown as Prisma.TransactionClient,
      {
        type: WorkflowType.BOOKING_CORRECTION,
        requesterId: 'p1',
        subjectPersonIds: ['p2'],
        requesterOrganizationUnitId: 'unit-a',
        preferredApproverId: 'p2',
      },
    );
    expect(result.approverId).toBe('p3');
  });
});
