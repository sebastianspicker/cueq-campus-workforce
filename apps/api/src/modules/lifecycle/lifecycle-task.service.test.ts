import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { LifecycleTaskService } from './lifecycle-task.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  task: 'c00000000000000000000002',
};

function setup(status: 'OPEN' | 'DONE', dependentCount = 0) {
  const current = {
    id: ids.task,
    instanceId: 'instance-1',
    key: 'contract',
    title: 'Contract',
    description: '',
    responsiblePersonId: ids.actor,
    responsibleGroupId: null,
    dependsOn: ['identity'],
    blocking: true,
    dueDate: new Date('2026-01-01T00:00:00.000Z'),
    status,
    completedAt: status === 'DONE' ? new Date('2026-01-01T12:00:00.000Z') : null,
    completedById: status === 'DONE' ? ids.actor : null,
    createdAt: new Date('2025-12-01T00:00:00.000Z'),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: ids.task }]),
    lifecycleTask: {
      findUnique: vi.fn().mockResolvedValue(current),
      count: vi.fn().mockResolvedValue(dependentCount),
      update: vi.fn(),
    },
    lifecycleTaskHistory: { create: vi.fn() },
    lifecycleInstance: { update: vi.fn().mockResolvedValue({}) },
  };
  const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
  const audit = { appendAudit: vi.fn() };
  return { service: new LifecycleTaskService(prisma as never, audit as never), tx, audit };
}

describe('LifecycleTaskService transitions', () => {
  it('keeps repeated completion idempotent without duplicate history or audit', async () => {
    const { service, tx, audit } = setup('DONE');

    await expect(
      service.complete(ids.actor, ids.task, { status: 'DONE', reason: 'Already complete' }),
    ).resolves.toMatchObject({ status: 'DONE', dueDate: '2026-01-01' });
    expect(tx.lifecycleTask.update).not.toHaveBeenCalled();
    expect(tx.lifecycleTaskHistory.create).not.toHaveBeenCalled();
    expect(audit.appendAudit).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
    const instanceLock = tx.$queryRaw.mock.calls[0]?.[0] as { strings?: readonly string[] };
    expect(instanceLock.strings?.join('')).toContain('FOR UPDATE OF i');
  });

  it('rejects reopening while a completed dependent exists', async () => {
    const { service, tx } = setup('DONE', 1);

    await expect(
      service.complete(ids.actor, ids.task, { status: 'OPEN', reason: 'Needs correction' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.lifecycleTask.update).not.toHaveBeenCalled();
  });

  it('rejects completion while a dependency remains open', async () => {
    const { service, tx } = setup('OPEN', 1);

    await expect(
      service.complete(ids.actor, ids.task, { status: 'DONE', reason: 'Attempted completion' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.lifecycleTask.update).not.toHaveBeenCalled();
  });

  it('keeps tasks of a cancelled checklist as they are', async () => {
    const { service, tx } = setup('OPEN');
    tx.$queryRaw.mockResolvedValue([{ id: ids.task, status: 'CANCELLED' }] as never);

    await expect(
      service.complete(ids.actor, ids.task, { status: 'DONE', reason: 'Finished' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.lifecycleInstance.update).not.toHaveBeenCalled();
  });

  it('lists tasks by due date and without cancelled checklists', async () => {
    const row = (n: number) => ({
      id: `task-${n}`,
      personId: ids.actor,
      responsiblePersonId: null,
      responsibleGroupId: 'group',
      dueDate: new Date(`2026-01-0${n}T00:00:00.000Z`),
      completedAt: null,
      createdAt: new Date('2025-12-01T00:00:00.000Z'),
    });
    const $queryRaw = vi.fn().mockResolvedValue([row(1), row(2)]);
    const person = {
      findMany: vi.fn().mockResolvedValue([{ id: ids.actor, firstName: 'Ada', lastName: 'Byron' }]),
    };
    const taskGroup = { findMany: vi.fn().mockResolvedValue([{ id: 'group', name: 'IT' }]) };
    const prisma = { $queryRaw, person, taskGroup };
    const service = new LifecycleTaskService(prisma as never, {} as never);
    const { nextCursor, items } = await service.inbox(ids.actor, { limit: 1 });
    expect(items[0]).toMatchObject({ personName: 'Ada Byron', responsibleName: 'IT' });
    const [first] = $queryRaw.mock.calls[0] as [{ sql: string }];
    expect(first.sql).toContain(`ORDER BY t."dueDate" ASC, t.id ASC`);
    expect(first.sql).toContain(`i.status <> 'CANCELLED'`);
    await service.inbox(ids.actor, { limit: 1, cursor: nextCursor });
    const [second] = $queryRaw.mock.calls[1] as [{ values: unknown[] }];
    expect(second.values).toEqual(expect.arrayContaining([row(1).dueDate, 'task-1']));
  });
});
