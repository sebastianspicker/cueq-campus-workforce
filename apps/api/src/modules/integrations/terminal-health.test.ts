import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getTerminalHealth } from './terminal-health.js';

const now = new Date('2026-03-02T08:00:00.000Z');
const terminal = (terminalId: string, lastSeenAt: Date | null, isActive = true) => ({
  terminalId,
  isActive,
  lastSeenAt,
  lastErrorCount: 0,
});
const prisma = {
  terminalDevice: {
    findMany: async () => [
      terminal('T-01', new Date(now.getTime() - 90_000)),
      terminal('T-02', null, false),
      terminal('T-03', new Date(now.getTime() + 60_000)),
    ],
  },
} as never;

describe('terminal health', () => {
  beforeAll(() => {
    vi.useFakeTimers({ now, toFake: ['Date'] });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('reports the age of the last heartbeat, never negative', async () => {
    const { terminals } = await getTerminalHealth(prisma, 'dev-terminal-token');
    expect(terminals[0]?.heartbeatAgeSeconds).toBe(90);
    expect(terminals[1]).toMatchObject({
      isActive: false,
      lastSeenAt: null,
      heartbeatAgeSeconds: null,
    });
    expect(terminals[2]?.heartbeatAgeSeconds).toBe(0);
  });

  it('needs the integration token', async () => {
    await expect(getTerminalHealth(prisma, 'wrong')).rejects.toThrow(/Invalid integration token/u);
  });
});
