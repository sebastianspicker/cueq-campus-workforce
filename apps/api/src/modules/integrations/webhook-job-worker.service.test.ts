import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchDueWebhooks } from './webhook-dispatch-run.js';
import { purgeFinishedWebhookEvents } from './webhook-event-retention.js';
import { WebhookJobWorker } from './webhook-job-worker.service.js';

vi.mock('./webhook-dispatch-run.js', () => ({ dispatchDueWebhooks: vi.fn(async () => null) }));
vi.mock('./webhook-event-retention.js', () => ({ purgeFinishedWebhookEvents: vi.fn() }));

const settings = { batchSize: 50, maxAttempts: 5, timeoutMs: 1_000, claimLeaseMs: 60_000 };

class DatabaseError extends Error {
  readonly code = 'P1001';
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(dispatchDueWebhooks).mockClear();
  vi.mocked(purgeFinishedWebhookEvents).mockClear();
});

function setup(job: object | null) {
  const webhookDispatchJob = {
    findUnique: vi.fn().mockResolvedValue(job),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    update: vi.fn(),
  };
  const webhookDispatchJobItem = { findFirst: vi.fn().mockResolvedValue(null) };
  const prisma = {
    webhookDispatchJob,
    webhookDispatchJobItem,
    $transaction: (run: (tx: unknown) => unknown): unknown => run(prisma),
  };
  const appendAudit = vi.fn();
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const worker = new WebhookJobWorker(prisma as never, { appendAudit } as never);
  return { worker, webhookDispatchJob, webhookDispatchJobItem, appendAudit, warn };
}

const pendingJob = {
  id: 'job-1',
  generation: 4,
  startedAt: null,
  requestedById: 'admin-1',
  settings,
};

describe('webhook job worker', () => {
  it('takes over a job with a new generation and completes it', async () => {
    const { worker, webhookDispatchJob, appendAudit } = setup(pendingJob);
    await worker.poll();

    expect(webhookDispatchJob.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          id: 'job-1',
          generation: 4,
          OR: [{ status: 'PENDING' }, { status: 'RUNNING', leaseUntil: { lte: expect.any(Date) } }],
        },
      }),
    );
    expect(webhookDispatchJob.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SUCCEEDED', activeKey: null }),
      }),
    );
    expect(appendAudit).toHaveBeenCalledTimes(1);
  });

  it('leaves a job alone that another process has claimed', async () => {
    const { worker, webhookDispatchJob, webhookDispatchJobItem } = setup(pendingJob);
    webhookDispatchJob.updateMany.mockResolvedValue({ count: 0 });
    await worker.poll();
    expect(webhookDispatchJobItem.findFirst).not.toHaveBeenCalled();
  });

  it('records an interruption and logs the error class and code, not the message', async () => {
    const { worker, webhookDispatchJob, webhookDispatchJobItem, warn } = setup(pendingJob);
    webhookDispatchJobItem.findFirst.mockRejectedValue(new DatabaseError('secret host name'));
    await worker.poll();

    expect(webhookDispatchJob.updateMany).toHaveBeenLastCalledWith({
      where: expect.objectContaining({ id: 'job-1', generation: 5 }),
      data: { failureCode: 'WORKER_INTERRUPTED' },
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('(DatabaseError P1001)'));
    expect(warn.mock.calls[0]?.[0]).not.toContain('secret host name');
  });

  it('starts jobs itself only when configured, and hands on the pause', async () => {
    const { worker } = setup(null);
    vi.stubEnv('WEBHOOK_AUTO_DISPATCH_SECONDS', undefined);
    await worker.poll();
    expect(dispatchDueWebhooks).not.toHaveBeenCalled();

    vi.stubEnv('WEBHOOK_AUTO_DISPATCH_SECONDS', '60');
    await worker.poll();
    expect(dispatchDueWebhooks).toHaveBeenCalledExactlyOnceWith(expect.anything(), 60_000);
  });

  it('deletes finished events only when a retention period is configured', async () => {
    const { worker } = setup(null);
    vi.stubEnv('WEBHOOK_EVENT_RETENTION_DAYS', undefined);
    await worker.purge();
    expect(purgeFinishedWebhookEvents).not.toHaveBeenCalled();

    vi.stubEnv('WEBHOOK_EVENT_RETENTION_DAYS', '90');
    await worker.purge();
    expect(purgeFinishedWebhookEvents).toHaveBeenCalledWith(expect.anything(), 90 * 86_400_000);
  });
});
