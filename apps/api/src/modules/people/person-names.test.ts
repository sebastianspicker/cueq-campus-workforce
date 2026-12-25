import { expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { CapabilitiesController } from './capabilities.controller.js';

it('names grantee, grantor and target of a grant', async () => {
  const row = {
    id: 'c00000000000000000000601',
    granteeId: 'c00000000000000000000602',
    grantedById: 'system:bootstrap',
    scope: 'ORGANIZATION',
    targetId: 'c00000000000000000000603',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const prisma = {
    capabilityGrant: { findMany: vi.fn().mockResolvedValue([row]) },
    person: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ id: row.granteeId, firstName: 'Ada', lastName: 'Lovelace' }]),
    },
    organizationUnit: {
      findMany: vi.fn().mockResolvedValue([{ id: row.targetId, name: 'Pforte' }]),
    },
  };
  const controller = new CapabilitiesController(
    prisma as unknown as PrismaService,
    {} as never,
    {} as never,
  );

  const { items } = await controller.list({});

  expect(items[0]).toMatchObject({
    granteeName: 'Ada Lovelace',
    grantedByName: null,
    targetName: 'Pforte',
  });
});
