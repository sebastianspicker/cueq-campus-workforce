import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller.js';

function setup(devices: Array<{ isActive: boolean; lastSeenAt: Date | null }>) {
  const prisma = {
    exportRun: { findFirst: vi.fn().mockResolvedValue(null) },
    hrImportRun: { findFirst: vi.fn().mockResolvedValue(null) },
    auditEntry: { findFirst: vi.fn().mockResolvedValue(null) },
    terminalDevice: {
      findMany: vi.fn(async ({ where }: { where?: { isActive?: boolean } }) =>
        devices.filter((d) => where?.isActive === undefined || d.isActive === where.isActive),
      ),
    },
  };
  return { prisma, controller: new HealthController(prisma as never) };
}

describe('HealthController', () => {
  it('ignores terminals that were taken out of service', async () => {
    const { controller } = setup([{ isActive: false, lastSeenAt: null }]);
    await expect(controller.readiness()).resolves.toMatchObject({
      degraded: false,
      operations: { terminal: { total: 0, stale: 0 } },
    });
    const { controller: withActive } = setup([{ isActive: true, lastSeenAt: null }]);
    await expect(withActive.readiness()).resolves.toMatchObject({
      degradedReasons: ['STALE_TERMINALS'],
    });
  });

  it('does not load the payroll file', async () => {
    const { controller, prisma } = setup([]);
    await controller.readiness();
    expect(prisma.exportRun.findFirst.mock.calls[0]?.[0].select).toEqual({
      exportedAt: true,
      checksum: true,
    });
  });

  it('reports the package version however the API was started', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    expect(setup([]).controller.check().version).toBe(version);
  });
});
