import { ConflictException } from '@nestjs/common';
import { WorkflowType } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { upsertWorkflowPolicy } from './workflow-assignment-policy.js';

describe('workflow policy upsert', () => {
  it('starts a version when it is saved, whatever date the caller sends', async () => {
    const create = vi.fn(async ({ data }) => ({ id: 'new', ...data }));
    const updateMany = vi.fn(async (_args: { data: { activeTo: Date } }) => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      workflowPolicy: { findMany: vi.fn().mockResolvedValue([]), updateMany, create },
    };
    const created = await upsertWorkflowPolicy(
      { $transaction: (work: (client: unknown) => unknown) => work(tx) } as never,
      { appendAudit: vi.fn() } as never,
      WorkflowType.LEAVE_REQUEST,
      {
        escalationDeadlineHours: 48,
        escalationRoles: ['HR'],
        maxDelegationDepth: 3,
        activeFrom: '2020-01-01T00:00:00.000Z',
      } as never,
    );
    expect(created.activeFrom).toEqual(updateMany.mock.calls[0]?.[0].data.activeTo);
    expect(created.activeFrom.getUTCFullYear()).toBeGreaterThan(2020);
  });

  it('refuses a change that was based on an outdated rule', async () => {
    const updateMany = vi.fn();
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
      workflowPolicy: { findMany: vi.fn().mockResolvedValue([{ id: 'newer' }]), updateMany },
    };
    const change = upsertWorkflowPolicy(
      { $transaction: (work: (client: unknown) => unknown) => work(tx) } as never,
      { appendAudit: vi.fn() } as never,
      WorkflowType.LEAVE_REQUEST,
      {
        escalationDeadlineHours: 48,
        escalationRoles: ['HR'],
        maxDelegationDepth: 3,
        expectedPolicyId: 'older',
      } as never,
    );
    await expect(change).rejects.toBeInstanceOf(ConflictException);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
