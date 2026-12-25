import { ForbiddenException } from '@nestjs/common';
import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import {
  dispatchDueWebhooks,
  dispatchWebhooks,
  requeueOutboxEvents,
} from './webhook-dispatch-run.js';

const user = (role: Role) => ({ subject: 's', email: 'a@example.test', role, claims: {} });
const jobId = 'c00000000000000000000009';

function setup(eventIds: string[]) {
  let active: { id: string; status: string } | null = null;
  const tx = {
    $executeRaw: vi.fn(),
    webhookDispatchJob: {
      findUnique: vi.fn(async () => active),
      create: vi.fn(async ({ data }: { data: { requestedById: string; total: number } }) => {
        active = { id: jobId, status: 'PENDING' };
        return { ...data, ...active };
      }),
    },
    domainEventOutbox: {
      findMany: vi.fn().mockResolvedValue(eventIds.map((id) => ({ id }))),
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
    },
  };
  const appendAudit = vi.fn();
  const dependencies = {
    prisma: { $transaction: (run: (client: typeof tx) => unknown) => run(tx) },
    personHelper: { personForUser: async () => ({ id: 'admin-1' }) },
    auditHelper: { appendAudit },
  } as never;
  return { tx, appendAudit, dependencies };
}

describe('webhook dispatch jobs', () => {
  it('gives a second API process the active job instead of a new one', async () => {
    const { tx, appendAudit, dependencies } = setup(['event-1']);
    await expect(dispatchDueWebhooks(dependencies)).resolves.toMatchObject({ jobId });
    await expect(dispatchDueWebhooks(dependencies)).resolves.toMatchObject({ jobId });

    expect(tx.webhookDispatchJob.create).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(appendAudit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ actorId: 'system:webhook-dispatch' }),
      tx,
    );
  });

  it('starts no scheduled job without due events, but answers an administrator', async () => {
    const { tx, appendAudit, dependencies } = setup([]);
    await expect(dispatchDueWebhooks(dependencies)).resolves.toBeNull();
    expect(tx.webhookDispatchJob.create).not.toHaveBeenCalled();
    expect(appendAudit).not.toHaveBeenCalled();

    await expect(dispatchWebhooks(dependencies, user(Role.ADMIN))).resolves.toEqual({
      jobId,
      status: 'PENDING',
    });
    await expect(dispatchWebhooks(dependencies, user(Role.HR))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('the pause between scheduled jobs', () => {
  it.each([
    ['holds a new job back while another process started one recently', 10_000, 0],
    ['starts one once the pause is over', 120_000, 1],
  ])('%s', async (_case, age, jobs) => {
    const { tx, dependencies } = setup(['event-1']);
    Object.assign(tx.webhookDispatchJob, {
      findFirst: vi.fn(async () => ({ createdAt: new Date(Date.now() - age) })),
    });

    await dispatchDueWebhooks(dependencies, 60_000);

    expect(tx.webhookDispatchJob.create).toHaveBeenCalledTimes(jobs);
  });
});

describe('requeueing exhausted events', () => {
  it('resets only failed events without attempts or a running delivery, with an audit entry', async () => {
    const { tx, appendAudit, dependencies } = setup([]);
    await expect(
      requeueOutboxEvents(dependencies, user(Role.ADMIN), { eventIds: [jobId] }),
    ).resolves.toEqual({ requeued: 2 });

    expect(tx.domainEventOutbox.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: [jobId] },
        status: 'FAILED',
        attempts: { gte: 5 },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: expect.any(Date) } }],
      },
      data: { status: 'PENDING', attempts: 0, nextAttemptAt: null },
    });
    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'WEBHOOK_EVENTS_REQUEUED', actorId: 'admin-1' }),
      tx,
    );
  });

  it('is reserved for administrators', async () => {
    const { tx, dependencies } = setup([]);
    await expect(requeueOutboxEvents(dependencies, user(Role.HR), {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.domainEventOutbox.updateMany).not.toHaveBeenCalled();
  });
});
