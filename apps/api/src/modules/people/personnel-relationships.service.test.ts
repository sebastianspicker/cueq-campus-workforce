import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { PersonnelRelationshipsService } from './personnel-relationships.service.js';

const ids = {
  actor: 'c00000000000000000000801',
  subject: 'c00000000000000000000802',
  related: 'c00000000000000000000803',
  relationship: 'c00000000000000000000804',
};
const stored = {
  id: ids.relationship,
  subjectPersonId: ids.subject,
  relatedPersonId: ids.related,
  kind: 'MENTOR',
  effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
  effectiveTo: null,
};
const input = {
  subjectPersonId: ids.subject,
  relatedPersonId: ids.related,
  kind: 'MENTOR',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  effectiveTo: null,
};

function setup(existing: object | null = null) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true, id: ids.subject }]),
    personnelRelationship: {
      findFirst: vi.fn().mockResolvedValue(existing),
      findUnique: vi.fn().mockResolvedValue(stored),
      create: vi.fn(async ({ data }) => ({ id: ids.relationship, ...data })),
      update: vi.fn(async ({ data }) => ({ ...stored, ...data })),
    },
  };
  const audit = { appendAudit: vi.fn() };
  const service = new PersonnelRelationshipsService(
    {
      $transaction: async (run: (client: typeof tx) => unknown) => run(tx),
    } as unknown as PrismaService,
    audit as never,
  );
  return { tx, audit, service };
}

describe('personnel relationships', () => {
  it('refuses a second relationship of the same kind and pair for the same time', async () => {
    const context = setup({ id: ids.relationship });

    await expect(context.service.create(ids.actor, input)).rejects.toMatchObject({
      status: 409,
      response: { code: 'RELATIONSHIP_EXISTS' },
    });
    expect(context.tx.personnelRelationship.create).not.toHaveBeenCalled();
  });

  it('ends a relationship with a date and names both people in the audit', async () => {
    const context = setup();

    await context.service.end(ids.actor, ids.relationship, {
      effectiveTo: '2026-06-30T00:00:00.000Z',
    });

    expect(context.tx.personnelRelationship.update).toHaveBeenCalledWith({
      where: { id: ids.relationship },
      data: { effectiveTo: new Date('2026-06-30T00:00:00.000Z') },
    });
    expect(context.audit.appendAudit.mock.calls[0]?.[0]).toMatchObject({
      action: 'PERSONNEL_RELATIONSHIP_ENDED',
      after: {
        subjectPersonId: ids.subject,
        relatedPersonId: ids.related,
        effectiveTo: '2026-06-30T00:00:00.000Z',
      },
    });
  });

  it('refuses an end before the start', async () => {
    const context = setup();

    await expect(
      context.service.end(ids.actor, ids.relationship, {
        effectiveTo: '2025-12-31T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(context.tx.personnelRelationship.update).not.toHaveBeenCalled();
  });
});
