import { expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { DocumentQueryService } from './document-query.service.js';

it('names the person and the appointment of a listed document', async () => {
  const row = {
    id: 'c00000000000000000000604',
    personId: 'c00000000000000000000602',
    assignmentId: 'c00000000000000000000605',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([row]),
    person: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ id: row.personId, firstName: 'Ada', lastName: 'Lovelace' }]),
    },
    employmentAssignment: {
      findMany: vi.fn().mockResolvedValue([{ id: row.assignmentId, label: 'Library' }]),
    },
  };
  const service = new DocumentQueryService(prisma as unknown as PrismaService, {} as never);

  const { items } = await service.list(row.personId, {});

  expect(items[0]).toMatchObject({ personName: 'Ada Lovelace', assignmentLabel: 'Library' });
});
