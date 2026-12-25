import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { recordTerminalHeartbeat } from './terminal-heartbeat.js';

const prisma = { $transaction: vi.fn() } as never;
const token = 'dev-terminal-token';

describe('terminal heartbeat validation', () => {
  it('rejects an observedAt more than five minutes in the future', async () => {
    const observedAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await expect(
      recordTerminalHeartbeat(prisma, token, { terminalId: 't1', observedAt }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects oversized details', async () => {
    await expect(
      recordTerminalHeartbeat(prisma, token, {
        terminalId: 't1',
        observedAt: new Date().toISOString(),
        details: { blob: 'x'.repeat(5_000) },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('measures details in UTF-8 bytes, not characters', async () => {
    await expect(
      recordTerminalHeartbeat(prisma, token, {
        terminalId: 't1',
        observedAt: new Date().toISOString(),
        details: 'ü'.repeat(2_500),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['bufferedRecords', 'errorCount'])('rejects %s above PostgreSQL int4', async (field) => {
    await expect(
      recordTerminalHeartbeat(prisma, token, {
        terminalId: 't1',
        observedAt: new Date().toISOString(),
        [field]: 2_147_483_648,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('terminal heartbeat storage', () => {
  const observedAt = '2026-08-04T08:00:00.000Z';

  function setup(device: object | null) {
    // No lock and no audit table: using either would fail these tests.
    const tx = {
      terminalDevice: {
        findUnique: vi.fn().mockResolvedValue(device),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      terminalHeartbeat: {
        create: vi.fn(async ({ data }: { data: object }) => ({ id: 'heartbeat-1', ...data })),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const client = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as never;
    return {
      tx,
      record: () => recordTerminalHeartbeat(client, token, { terminalId: 't1', observedAt }),
    };
  }

  it('stores the row without a lock or an audit entry and removes only old rows of the device', async () => {
    const { tx, record } = setup({ id: 'device-1', isActive: true });
    await expect(record()).resolves.toMatchObject({ id: 'heartbeat-1', terminalId: 't1' });

    expect(tx.terminalDevice.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'device-1',
        OR: [{ lastSeenAt: null }, { lastSeenAt: { lte: new Date(observedAt) } }],
      },
      data: { lastSeenAt: new Date(observedAt), lastErrorCount: 0 },
    });
    const [[{ where }]] = tx.terminalHeartbeat.deleteMany.mock.calls as [
      [{ where: { terminalDeviceId: string; observedAt: { lt: Date } } }],
    ];
    expect(where.terminalDeviceId).toBe('device-1');
    expect(Date.now() - where.observedAt.lt.getTime()).toBeGreaterThanOrEqual(30 * 86_400_000);
  });

  it.each([null, { id: 'device-1', isActive: false }])('refuses device %o', async (device) => {
    const { tx, record } = setup(device);
    await expect(record()).rejects.toThrow(/registration not found/iu);
    expect(tx.terminalHeartbeat.create).not.toHaveBeenCalled();
  });
});
