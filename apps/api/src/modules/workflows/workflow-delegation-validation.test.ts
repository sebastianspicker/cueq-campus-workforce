import { Role, WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import {
  delegationCandidates,
  ensureValidDelegationTarget,
  validateInlineDelegation,
} from './workflow-delegation-validation.helper.js';

/** A lead whose record still names unit A while the current appointment is in unit B. */
function store(left = false) {
  const moved = {
    id: 'lead',
    role: Role.TEAM_LEAD,
    organizationUnitId: 'unit-a',
    employmentAssignments: [
      {
        employmentStartDate: null,
        employmentEndDate: null,
        terms: [{ organizationUnitId: 'unit-b' }],
      },
    ],
  };
  const boss = { id: 'boss', role: Role.HR, organizationUnitId: 'unit-a' };
  const people = [moved, { ...boss, employmentAssignments: [] }];
  return {
    person: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        people.find((person) => person.id === where.id),
      ),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] }; AND?: unknown[] } }) =>
        // Only the query that asks for current staff leaves out who has left.
        people.filter(
          (person) =>
            where.id.in.includes(person.id) && !(left && where.AND && person.id === 'lead'),
        ),
      ),
    },
  } as never;
}

const target = (organizationUnitId: string, db = store()) =>
  ensureValidDelegationTarget(
    {
      delegatorId: 'boss',
      delegateId: 'lead',
      workflowType: WorkflowType.LEAVE_REQUEST,
      organizationUnitId,
    },
    db,
  );
const inline = (actorOrganizationUnitId: string, db = store()) =>
  validateInlineDelegation(
    {
      delegateToId: 'lead',
      actorId: 'other',
      actorRole: Role.TEAM_LEAD,
      actorOrganizationUnitId,
      requesterId: 'requester',
      workflowType: WorkflowType.LEAVE_REQUEST,
    },
    db,
  );

describe('delegation targets', () => {
  it('belong to the unit of their current appointment', async () => {
    await expect(target('unit-b')).resolves.toBeUndefined();
    await expect(target('unit-a')).rejects.toThrow('organization unit');
    await expect(inline('unit-b')).resolves.toBeUndefined();
    await expect(inline('unit-a')).rejects.toThrow('organization unit');
  });

  it('still work here', async () => {
    await expect(target('unit-b', store(true))).rejects.toThrow('no longer works here');
    await expect(inline('unit-b', store(true))).rejects.toThrow('no longer works here');
  });

  it('are never a person the request is about', async () => {
    await expect(
      validateInlineDelegation(
        {
          delegateToId: 'lead',
          actorId: 'boss',
          actorRole: Role.HR,
          actorOrganizationUnitId: 'unit-a',
          requesterId: 'requester',
          affectedPersonIds: ['lead'],
          workflowType: WorkflowType.LEAVE_REQUEST,
        },
        store(),
      ),
    ).rejects.toThrow('about');
  });
});

describe('delegationCandidates', () => {
  const person = (id: string, role: Role, organizationUnitId: string) => ({
    id,
    role,
    organizationUnitId,
    firstName: id,
    lastName: id,
    employmentAssignments: [],
  });
  const people = [
    person('me', Role.TEAM_LEAD, 'unit-a'),
    person('neighbour', Role.TEAM_LEAD, 'unit-a'),
    person('elsewhere', Role.TEAM_LEAD, 'unit-b'),
    person('planner', Role.SHIFT_PLANNER, 'unit-a'),
    person('clerk', Role.EMPLOYEE, 'unit-a'),
    person('personnel', Role.HR, 'unit-b'),
  ];
  const db = {
    person: {
      findUnique: async () => people[0],
      findMany: async ({
        where,
      }: {
        where: { id: { in?: string[]; not?: string }; role?: { in?: Role[] } };
      }) =>
        people.filter(
          (one) =>
            one.id !== where.id.not &&
            (!where.id.in || where.id.in.includes(one.id)) &&
            (!where.role?.in || where.role.in.includes(one.role)),
        ),
    },
  } as never;
  const ids = async (workflowType: WorkflowType | null) =>
    (await delegationCandidates({ delegatorId: 'me', workflowType }, db)).map((one) => one.id);

  it('offers only people the rule would be accepted for', async () => {
    expect(await ids(WorkflowType.LEAVE_REQUEST)).toEqual(['neighbour', 'personnel']);
    expect(await ids(WorkflowType.SHIFT_SWAP)).toEqual(['planner', 'personnel']);
    expect(await ids(null)).toEqual(['personnel']);
  });

  it('returns nothing but id and name', async () => {
    const [first] = await delegationCandidates({ delegatorId: 'me', workflowType: null }, db);
    expect(first).toEqual({ id: 'personnel', name: 'personnel personnel' });
  });
});
