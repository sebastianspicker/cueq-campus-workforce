import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { CapabilitiesController } from './capabilities.controller.js';

const ids = {
  admin: 'c00000000000000000000501',
  grantee: 'c00000000000000000000502',
  grant: 'c00000000000000000000503',
};
const user = { subject: ids.admin } as never;

function setup(existing: Record<string, unknown> | null = null) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    person: { findUnique: vi.fn().mockResolvedValue({ id: ids.grantee }) },
    capabilityGrant: {
      findFirst: vi.fn().mockResolvedValue(existing),
      findUnique: vi.fn().mockResolvedValue({ id: ids.grant, revokedAt: null }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: ids.grant, revokedAt: new Date() }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn(async ({ data }) => ({ id: ids.grant, ...data })),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    capabilityGrant: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const audit = { appendAudit: vi.fn() };
  const controller = new CapabilitiesController(
    prisma as unknown as PrismaService,
    { personForUser: vi.fn().mockResolvedValue({ id: ids.admin }) } as never,
    audit as never,
  );
  return { tx, prisma, audit, controller };
}

const grant = (granteeId = ids.grantee) => ({
  granteeId,
  capability: 'documents.read',
  scope: 'GLOBAL',
  targetId: null,
  activeFrom: '2026-01-01T00:00:00.000Z',
  activeTo: '2027-01-01T00:00:00.000Z',
  reason: 'Personnel office',
});

describe('capability grant administration', () => {
  it('refuses a grant to oneself and creates nothing', async () => {
    const context = setup();

    await expect(context.controller.create(user, grant(ids.admin))).rejects.toMatchObject({
      status: 403,
      response: { code: 'OWN_CAPABILITY_GRANT' },
    });
    expect(context.tx.capabilityGrant.create).not.toHaveBeenCalled();
  });

  it('refuses a second grant that overlaps the same right', async () => {
    const context = setup({ id: ids.grant });

    await expect(context.controller.create(user, grant())).rejects.toMatchObject({
      status: 409,
      response: { code: 'CAPABILITY_GRANT_EXISTS' },
    });
    expect(context.tx.capabilityGrant.create).not.toHaveBeenCalled();
    expect(context.tx.capabilityGrant.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      granteeId: ids.grantee,
      capability: 'documents.read',
      scope: 'GLOBAL',
      targetId: null,
      revokedAt: null,
      activeFrom: { lt: new Date('2027-01-01T00:00:00.000Z') },
    });
  });

  it('records the period of a new grant', async () => {
    const context = setup();

    await context.controller.create(user, grant());

    expect(context.audit.appendAudit.mock.calls[0]?.[0].after).toMatchObject({
      activeFrom: '2026-01-01T00:00:00.000Z',
      activeTo: '2027-01-01T00:00:00.000Z',
    });
  });

  it('keeps the reason of a revocation', async () => {
    const context = setup();

    await context.controller.revoke(user, ids.grant, { reason: 'Changed to the library' });

    expect(context.audit.appendAudit.mock.calls[0]?.[0].reason).toBe('Changed to the library');
  });

  it('filters the list by person, right and state', async () => {
    const context = setup();

    await context.controller.list({
      granteeId: ids.grantee,
      capability: 'documents.read',
      active: 'true',
    });

    const where = context.prisma.capabilityGrant.findMany.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({ granteeId: ids.grantee, capability: 'documents.read' });
    expect(where.AND).toContainEqual(expect.objectContaining({ revokedAt: null }));
  });
});

describe('default self-service rights', () => {
  it('audits switching one on and off', async () => {
    const context = setup();
    const table = {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }) => data),
      delete: vi.fn(),
    };
    Object.assign(context.tx, { defaultCapability: table });

    await context.controller.enableDefault(user, {
      capability: 'documents.read',
      reason: 'Self-service',
    });
    table.findUnique.mockResolvedValue({ capability: 'documents.read' });
    await context.controller.removeDefault(user, 'documents.read', {});

    expect(context.audit.appendAudit.mock.calls.map(([entry]) => entry.action)).toEqual([
      'DEFAULT_CAPABILITY_ENABLED',
      'DEFAULT_CAPABILITY_DISABLED',
    ]);
  });

  it('accepts self-service rights only', async () => {
    const context = setup();

    await expect(
      context.controller.enableDefault(user, { capability: 'personnel.manage', reason: 'x' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
