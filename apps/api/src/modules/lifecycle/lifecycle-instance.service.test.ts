import { ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { LifecycleInstanceService } from './lifecycle-instance.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  person: 'c00000000000000000000002',
  assignment: 'c00000000000000000000003',
  template: 'c00000000000000000000004',
};

describe('LifecycleInstanceService activation', () => {
  it('returns the original immutable task snapshot on an idempotent retry', async () => {
    const createdAt = new Date('2026-01-01T10:00:00.000Z');
    const task = {
      id: 'task-1',
      instanceId: 'instance-1',
      key: 'first',
      title: 'First',
      description: '',
      responsiblePersonId: ids.person,
      responsibleGroupId: null,
      dependsOn: [],
      blocking: true,
      dueDate: new Date('2026-01-01T00:00:00.000Z'),
      status: 'OPEN',
      completedAt: null,
      completedById: null,
      createdAt,
    };
    const existing = {
      id: 'instance-1',
      templateId: ids.template,
      assignmentId: ids.assignment,
      personId: ids.person,
      organizationUnitId: 'ou-1',
      eventKey: 'manual:onboarding',
      snapshot: {
        definition: {
          tasks: [
            {
              key: 'first',
              title: 'First',
              description: '',
              responsibleKind: 'SUBJECT',
              responsibleId: null,
              dueOffsetDays: 0,
              dependsOn: [],
              blocking: true,
            },
          ],
        },
      },
      baseDate: new Date('2026-01-01T00:00:00.000Z'),
      status: 'ACTIVE',
      createdAt,
      tasks: [task],
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ acquired: true, personId: ids.person }]),
      lifecycleAutomationRule: { findUnique: vi.fn() },
      lifecycleInstance: { findUnique: vi.fn().mockResolvedValue(existing), create: vi.fn() },
      lifecycleTemplate: { findUnique: vi.fn() },
      lifecycleTask: { create: vi.fn() },
    };
    const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
    const assignments = {
      resolveInterval: vi.fn().mockResolvedValue({ organizationUnitId: 'ou-1' }),
    };
    const capabilities = {
      assert: vi.fn().mockResolvedValue(undefined),
      allows: vi.fn().mockResolvedValue(true),
    };
    const service = new LifecycleInstanceService(
      prisma as never,
      assignments as never,
      capabilities as never,
      { appendAudit: vi.fn() } as never,
      { append: vi.fn() } as never,
    );

    const result = await service.activate(ids.actor, {
      templateId: ids.template,
      personId: ids.person,
      assignmentId: ids.assignment,
      eventKey: 'manual:onboarding',
      baseDate: '2026-01-01',
    });

    expect(result).toMatchObject({
      id: 'instance-1',
      baseDate: '2026-01-01',
      tasks: [{ id: 'task-1', dueDate: '2026-01-01' }],
      // Whoever cannot open the task is named, so that somebody can grant the right.
      responsibleWithoutAccess: [ids.person],
    });
    expect(tx.lifecycleTemplate.findUnique).not.toHaveBeenCalled();
    expect(tx.lifecycleTask.create).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(5);

    await expect(
      service.activate(ids.actor, {
        templateId: ids.template,
        personId: ids.person,
        assignmentId: ids.assignment,
        eventKey: 'manual:onboarding',
        baseDate: '2026-02-01',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unauthorized appointment before resolving private terms', async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) };
    const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
    const assignments = { resolveInterval: vi.fn() };
    const service = new LifecycleInstanceService(
      prisma as never,
      assignments as never,
      { assert: vi.fn() } as never,
      { appendAudit: vi.fn() } as never,
      { append: vi.fn() } as never,
    );

    await expect(
      service.activate(ids.actor, {
        templateId: ids.template,
        personId: ids.person,
        assignmentId: ids.assignment,
        eventKey: 'manual:unauthorized',
        baseDate: '2026-01-01',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(assignments.resolveInterval).not.toHaveBeenCalled();
  });
});

describe('LifecycleInstanceService cancellation', () => {
  function setup(status: string) {
    const instance = {
      id: 'instance-1',
      eventKey: 'automation:rule:assignment:2026-03-31',
      baseDate: new Date('2026-03-31T00:00:00.000Z'),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      status,
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: instance.id }]),
      lifecycleInstance: {
        findUnique: vi.fn(async () => ({ ...instance })),
        update: vi.fn(async ({ data }) => Object.assign(instance, data)),
      },
    };
    const audit = { appendAudit: vi.fn() };
    const service = new LifecycleInstanceService(
      { $transaction: vi.fn((run) => run(tx)) } as never,
      {} as never,
      {} as never,
      audit as never,
      { append: vi.fn() } as never,
    );
    return { service, tx, audit, instance };
  }

  it('cancels a running checklist once and records why', async () => {
    const { service, tx, audit } = setup('ACTIVE');
    const reason = 'The person did not start.';
    await expect(service.cancel(ids.actor, 'instance-1', { reason })).resolves.toMatchObject({
      status: 'CANCELLED',
      eventKey: 'automation:rule:assignment:2026-03-31',
    });
    await service.cancel(ids.actor, 'instance-1', { reason });
    expect(tx.lifecycleInstance.update).toHaveBeenCalledOnce();
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'LIFECYCLE_INSTANCE_CANCELLED', reason }),
      tx,
    );
  });

  it('refuses a complete checklist and people without the scope', async () => {
    const complete = setup('COMPLETE');
    await expect(
      complete.service.cancel(ids.actor, 'instance-1', { reason: 'Wrong' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const foreign = setup('ACTIVE');
    foreign.tx.$queryRaw.mockResolvedValue([]);
    await expect(
      foreign.service.cancel(ids.actor, 'instance-1', { reason: 'Wrong' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(foreign.tx.lifecycleInstance.update).not.toHaveBeenCalled();
  });

  it('releases the event key of a superseded checklist but leaves a complete one alone', async () => {
    const active = setup('ACTIVE');
    await active.service.cancelSuperseded(ids.actor, 'instance-1');
    expect(active.instance).toMatchObject({
      status: 'CANCELLED',
      eventKey: 'automation:rule:assignment:2026-03-31:superseded:instance-1',
    });
    const complete = setup('COMPLETE');
    await complete.service.cancelSuperseded(ids.actor, 'instance-1');
    expect(complete.tx.lifecycleInstance.update).not.toHaveBeenCalled();
  });
});

describe('LifecycleInstanceService list', () => {
  it('reads only running or only finished checklists on request', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);
    const service = new LifecycleInstanceService(
      { $queryRaw } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const sql = (call: number) => ($queryRaw.mock.calls[call]?.[0] as { sql: string }).sql;
    await service.list(ids.actor, { status: 'ACTIVE' });
    await service.list(ids.actor, { status: 'FINISHED' });
    await service.list(ids.actor, {});
    expect(sql(0)).toContain(`i.status = 'ACTIVE'`);
    expect(sql(1)).toContain(`i.status <> 'ACTIVE'`);
    expect(sql(2)).not.toContain(`i.status`.concat(` <> 'ACTIVE'`));
  });
});
