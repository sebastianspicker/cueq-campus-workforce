import { describe, expect, it, vi } from 'vitest';
import {
  deleteWorkflowDelegationInTransaction,
  updateWorkflowDelegationInTransaction,
} from './workflow-delegation-mutation.helper.js';

const stored = {
  id: 'rule',
  delegatorId: 'lead',
  delegateId: 'deputy',
  workflowType: 'LEAVE_REQUEST',
  organizationUnitId: null,
  activeFrom: new Date('2026-01-01T00:00:00Z'),
  activeTo: new Date('2026-12-31T00:00:00Z'),
  isActive: true,
  priority: 1,
};

const snapshot = {
  delegatorId: 'lead',
  delegateId: 'deputy',
  workflowType: 'LEAVE_REQUEST',
  organizationUnitId: null,
  activeFrom: '2026-01-01T00:00:00.000Z',
  activeTo: '2026-12-31T00:00:00.000Z',
  isActive: true,
  priority: 1,
};

function store() {
  const person = (id: string) => ({
    id,
    role: 'TEAM_LEAD',
    organizationUnitId: 'unit',
    employmentAssignments: [],
  });
  return {
    $queryRaw: vi.fn(async () => [{ acquired: true }]),
    person: {
      findUnique: vi.fn(async () => person('lead')),
      findMany: vi.fn(async () => [person('deputy')]),
    },
    workflowDelegationRule: {
      findUnique: vi.fn(async () => stored),
      update: vi.fn(async ({ data }: { data: { isActive?: boolean } }) => ({
        ...stored,
        isActive: data.isActive ?? stored.isActive,
      })),
      delete: vi.fn(),
    },
  };
}

describe('a rule whose substitute has left', () => {
  const change = (payload: object) => {
    const db = store();
    db.person.findMany.mockResolvedValue([]);
    return updateWorkflowDelegationInTransaction(
      db as never,
      { appendAudit: vi.fn() },
      'hr',
      'rule',
      payload,
    );
  };

  it('can be ended sooner or switched off', async () => {
    await expect(change({ activeTo: '2026-06-01T00:00:00.000Z' })).resolves.toBeDefined();
    await expect(change({ isActive: false })).resolves.toBeDefined();
  });

  it('cannot be prolonged, opened up or changed otherwise', async () => {
    for (const payload of [
      { activeTo: '2027-06-01T00:00:00.000Z' },
      { activeTo: null },
      { isActive: true },
      { activeTo: '2026-06-01T00:00:00.000Z', workflowType: null },
      { activeTo: '2026-06-01T00:00:00.000Z', activeFrom: '2025-01-01T00:00:00.000Z' },
    ])
      await expect(change(payload), JSON.stringify(payload)).rejects.toThrow();
  });
});

describe('the audit trail of a substitute rule', () => {
  it('records period, state and priority before and after a change', async () => {
    const audit = { appendAudit: vi.fn() };
    await updateWorkflowDelegationInTransaction(store() as never, audit, 'hr', 'rule', {
      isActive: false,
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ before: snapshot, after: { ...snapshot, isActive: false } }),
      expect.anything(),
    );
  });

  it('keeps the whole rule when it is removed', async () => {
    const audit = { appendAudit: vi.fn() };
    await deleteWorkflowDelegationInTransaction(store() as never, audit, 'hr', 'rule');
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ before: snapshot }),
      expect.anything(),
    );
  });
});
