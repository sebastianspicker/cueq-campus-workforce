import { describe, expect, it, vi } from 'vitest';
import { assertUtcSession } from './assert-utc-session.js';

const sessionIn = (zone: string) => ({
  $queryRaw: vi.fn().mockResolvedValue([{ TimeZone: zone }]),
});

describe('database session time zone', () => {
  it.each(['UTC', 'Etc/UTC', 'GMT'])('accepts %s', async (zone) => {
    const warn = vi.fn();
    await assertUtcSession(sessionIn(zone), { warn }, { NODE_ENV: 'production' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses to start in another zone and names the fix', async () => {
    await expect(
      assertUtcSession(sessionIn('Europe/Berlin'), { warn: vi.fn() }, { NODE_ENV: 'production' }),
    ).rejects.toThrow("ALTER ROLE <user> SET timezone TO 'UTC'");
  });

  it('only warns in development and test', async () => {
    const warn = vi.fn();
    await assertUtcSession(sessionIn('Europe/Berlin'), { warn }, { NODE_ENV: 'development' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Europe/Berlin'));
  });
});
