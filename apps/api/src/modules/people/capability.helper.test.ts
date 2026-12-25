import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { CapabilityHelper } from './capability.helper.js';

const ids = {
  actor: 'c00000000000000000000401',
  person: 'c00000000000000000000402',
  organization: 'c00000000000000000000403',
};

describe('capability grants', () => {
  it('offers self scope only for the actor and always constrains active, non-revoked grants', async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: 'grant-1' });
    const helper = new CapabilityHelper({
      capabilityGrant: { findFirst },
    } as unknown as PrismaService);

    await expect(helper.allows(ids.actor, 'personnel.read', { personId: ids.actor })).resolves.toBe(
      true,
    );

    const where = findFirst.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({
      granteeId: ids.actor,
      capability: 'personnel.read',
      revokedAt: null,
      activeFrom: { lte: expect.any(Date) },
    });
    expect(where.AND[1].OR).toEqual(
      expect.arrayContaining([
        { scope: 'GLOBAL', targetId: null },
        { scope: 'SELF', targetId: null },
        { scope: 'PERSON', targetId: ids.actor },
      ]),
    );

    expect(where.AND[2]).toMatchObject({
      OR: [{ scope: 'SELF' }, { grantee: expect.any(Object) }],
    });

    findFirst.mockClear();
    await helper.allows(ids.actor, 'personnel.read', { personId: ids.person });
    expect(findFirst.mock.calls[0]?.[0].where.AND[1].OR).not.toContainEqual({
      scope: 'SELF',
      targetId: null,
    });
  });

  it('uses only the supplied verified resource identifiers and rejects absent grants', async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const helper = new CapabilityHelper({
      capabilityGrant: { findFirst },
    } as unknown as PrismaService);

    await expect(
      helper.assert(ids.actor, 'personnel.manage', {
        personId: ids.person,
        organizationUnitId: ids.organization,
      }),
    ).rejects.toMatchObject({
      response: { code: 'CAPABILITY_REQUIRED' },
    });
    expect(findFirst.mock.calls[0]?.[0].where.AND[1].OR).toEqual([
      { scope: 'GLOBAL', targetId: null },
      { scope: 'PERSON', targetId: ids.person },
      { scope: 'ORGANIZATION', targetId: ids.organization },
    ]);
  });
});

describe('default self-service rights', () => {
  function setup(enabled: boolean, current = true) {
    const prisma = {
      capabilityGrant: { findFirst: vi.fn().mockResolvedValue(null) },
      defaultCapability: { findUnique: vi.fn().mockResolvedValue(enabled ? {} : null) },
      person: { findFirst: vi.fn().mockResolvedValue(current ? { id: ids.actor } : null) },
    };
    return new CapabilityHelper(prisma as unknown as PrismaService);
  }
  const own = { personId: ids.actor };

  it('covers the own data of current staff only', async () => {
    await expect(setup(true).allows(ids.actor, 'personnel.read', own)).resolves.toBe(true);
    await expect(
      setup(true).allows(ids.actor, 'personnel.read', { personId: ids.person }),
    ).resolves.toBe(false);
    await expect(setup(true, false).allows(ids.actor, 'personnel.read', own)).resolves.toBe(false);
    await expect(setup(false).allows(ids.actor, 'personnel.read', own)).resolves.toBe(false);
    await expect(setup(true).allows(ids.actor, 'personnel.manage', own)).resolves.toBe(false);
  });
});
