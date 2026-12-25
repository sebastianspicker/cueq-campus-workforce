import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { finalizeJobItem, renewJobOwnership } from './webhook-job-ownership.js';

const ownership = { id: 'job-1', owner: 'worker-a', generation: 2 };

/** One stored job; a row matches only with the same owner, generation and a live lease. */
function setup(stored: { owner: string; generation: number; leaseUntil: Date }) {
  const item = { outcome: null as string | null };
  const tx = {
    webhookDispatchJob: {
      updateMany: vi.fn(
        async ({ where }: { where: typeof ownership & { leaseUntil: { gt: Date } } }) => ({
          count: Number(
            where.owner === stored.owner &&
              where.generation === stored.generation &&
              stored.leaseUntil > where.leaseUntil.gt,
          ),
        }),
      ),
      update: vi.fn(),
    },
    webhookDispatchJobItem: {
      updateMany: vi.fn(async ({ data }: { data: { outcome: string } }) => {
        if (item.outcome) return { count: 0 };
        item.outcome = data.outcome;
        return { count: 1 };
      }),
    },
  };
  return { tx, client: tx as never };
}

const live = () => new Date(Date.now() + 60_000);

describe('webhook job ownership', () => {
  it.each([
    ['another worker owns the job', { owner: 'worker-b', generation: 2, leaseUntil: live() }],
    ['the job was taken over', { owner: 'worker-a', generation: 3, leaseUntil: live() }],
    ['the lease has expired', { owner: 'worker-a', generation: 2, leaseUntil: new Date(0) }],
  ])('refuses to renew or finalize when %s', async (_case, stored) => {
    const { tx, client } = setup(stored);
    await expect(renewJobOwnership(client, ownership, 60_000)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      finalizeJobItem(client, ownership, 60_000, 'item-1', 'DELIVERED'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.webhookDispatchJobItem.updateMany).not.toHaveBeenCalled();
  });

  it('counts an outcome once', async () => {
    const { tx, client } = setup({ owner: 'worker-a', generation: 2, leaseUntil: live() });
    await finalizeJobItem(client, ownership, 60_000, 'item-1', 'FAILED');
    await expect(finalizeJobItem(client, ownership, 60_000, 'item-1', 'FAILED')).rejects.toThrow(
      /already finalized/u,
    );

    expect(tx.webhookDispatchJob.update).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        data: expect.objectContaining({
          processed: { increment: 1 },
          failed: { increment: 1 },
          delivered: { increment: 0 },
        }),
      }),
    );
  });
});
