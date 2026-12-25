import { reconciliationHash } from './reconciliation-hash.js';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import type { CapabilityHelper } from './capability.helper.js';
import { PersonnelReconciliationService } from './personnel-reconciliation.service.js';

const ids = {
  actor: 'c00000000000000000000101',
  person: 'c00000000000000000000102',
  otherPerson: 'c00000000000000000000103',
  source: 'c00000000000000000000104',
};

type TxOverrides = {
  ownership?: Record<string, 'CUEQ' | 'SOURCE'>;
  existingRecord?: Record<string, unknown> | null;
  field?: Record<string, unknown> | null;
  pending?: Record<string, unknown> | null;
};

function setup(overrides: TxOverrides = {}) {
  const tx = {
    // Lock and scope queries: everyone asked for is free and in scope.
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true, id: ids.person }, {}]),
    hrSourceSystem: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: ids.source, code: 'b' }),
      findUnique: vi.fn().mockResolvedValue({
        id: ids.source,
        ownershipProfile: overrides.ownership ?? { preferredName: 'SOURCE' },
      }),
    },
    externalHrRecord: {
      findUnique: vi.fn().mockResolvedValue(overrides.existingRecord ?? null),
      findMany: vi
        .fn()
        .mockResolvedValue(
          overrides.existingRecord
            ? [{ externalRecordId: 'employee-42', ...overrides.existingRecord }]
            : [],
        ),
      upsert: vi.fn().mockResolvedValue({}),
    },
    personnelField: {
      findMany: vi
        .fn()
        .mockResolvedValue(
          overrides.field
            ? [{ personId: ids.person, key: 'preferredName', ...overrides.field }]
            : [],
        ),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      upsert: vi.fn().mockResolvedValue({}),
    },
    person: {
      update: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
    },
    profileChangeRequest: {
      findMany: vi
        .fn()
        .mockResolvedValue(
          overrides.pending
            ? [{ personId: ids.person, fieldKey: 'preferredName', ...overrides.pending }]
            : [],
        ),
      update: vi.fn().mockResolvedValue({}),
    },
    personnelChangeOutbox: { update: vi.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  } as unknown as PrismaService;
  const capabilities = {
    assert: vi.fn().mockResolvedValue(undefined),
  } as unknown as CapabilityHelper;
  const audit = {
    appendAudit: vi.fn().mockResolvedValue(undefined),
    appendAuditMany: vi.fn().mockResolvedValue(undefined),
  } as unknown as AuditHelper;
  return {
    tx,
    capabilities,
    audit,
    service: new PersonnelReconciliationService(prisma, capabilities, audit),
  };
}

function payload(
  fields: Record<string, string>,
  revision = 'rev-1',
  expected: string | null = null,
) {
  return {
    records: [
      {
        personId: ids.person,
        externalRecordId: 'employee-42',
        expectedSourceRevision: expected,
        revision,
        fields,
      },
    ],
  };
}

describe('personnel source reconciliation', () => {
  it('bootstraps an absent source-owned field with immutable source ownership', async () => {
    const context = setup();

    const result = await context.service.reconcile(
      ids.actor,
      ids.source,
      payload({ preferredName: 'Ada' }),
    );

    expect(result).toEqual({
      items: [
        {
          personId: ids.person,
          personName: '',
          status: 'APPLIED',
          appliedFields: 1,
          ignoredFields: 0,
        },
      ],
    });
    expect(context.tx.personnelField.upsert).toHaveBeenCalledWith({
      where: { personId_key: { personId: ids.person, key: 'preferredName' } },
      create: expect.objectContaining({
        personId: ids.person,
        key: 'preferredName',
        value: 'Ada',
        ownerSystemId: ids.source,
        sourceRevision: 'rev-1',
      }),
      update: { value: 'Ada', sourceRevision: 'rev-1', revision: { increment: 1 } },
    });
  });

  it('records but ignores values configured as cueq-owned', async () => {
    const context = setup({ ownership: { preferredName: 'CUEQ' } });

    const result = await context.service.reconcile(
      ids.actor,
      ids.source,
      payload({ preferredName: 'External value' }),
    );

    expect(result.items[0]).toMatchObject({ appliedFields: 0, ignoredFields: 1 });
    expect(context.tx.personnelField.upsert).not.toHaveBeenCalled();
    expect(context.tx.externalHrRecord.upsert).toHaveBeenCalledTimes(1);
  });

  it('acknowledges an externally owned approved change only when the matching value imports', async () => {
    const context = setup({
      existingRecord: {
        personId: ids.person,
        revision: 'rev-1',
        payloadHash: 'old-hash',
      },
      field: { ownerSystemId: ids.source },
      pending: { id: 'request-1', requestedValue: 'Ada', status: 'PENDING_SYNC' },
    });

    await context.service.reconcile(
      ids.actor,
      ids.source,
      payload({ preferredName: 'Ada' }, 'rev-2', 'rev-1'),
    );

    expect(context.tx.profileChangeRequest.update).toHaveBeenCalledWith({
      where: { id: 'request-1' },
      data: { status: 'APPLIED', resolvedAt: expect.any(Date) },
    });
    expect(context.tx.personnelChangeOutbox.update).toHaveBeenCalledWith({
      where: { requestId: 'request-1' },
      data: {
        status: 'APPLIED',
        acknowledgedAt: expect.any(Date),
        acknowledgedRevision: 'rev-2',
      },
    });
  });

  it('treats an identical duplicate source revision as unchanged', async () => {
    const fields = { preferredName: 'Ada' };
    const context = setup({
      existingRecord: {
        personId: ids.person,
        revision: 'rev-1',
        payloadHash: reconciliationHash(fields),
      },
    });

    const result = await context.service.reconcile(
      ids.actor,
      ids.source,
      payload(fields, 'rev-1', null),
    );

    expect(result.items[0]).toMatchObject({ status: 'UNCHANGED', appliedFields: 0 });
    expect(context.tx.personnelField.upsert).not.toHaveBeenCalled();
    expect(context.tx.externalHrRecord.upsert).not.toHaveBeenCalled();
  });

  it('rejects one source revision reused for different content or a different person', async () => {
    const contentConflict = setup({
      existingRecord: {
        personId: ids.person,
        revision: 'rev-1',
        payloadHash: reconciliationHash({ preferredName: 'Old' }),
      },
    });
    await expect(
      contentConflict.service.reconcile(
        ids.actor,
        ids.source,
        payload({ preferredName: 'New' }, 'rev-1', null),
      ),
    ).rejects.toThrow('cannot describe different content');

    const identityConflict = setup({
      existingRecord: {
        personId: ids.otherPerson,
        revision: 'rev-1',
        payloadHash: reconciliationHash({ preferredName: 'Ada' }),
      },
    });
    await expect(
      identityConflict.service.reconcile(
        ids.actor,
        ids.source,
        payload({ preferredName: 'Ada' }, 'rev-1', null),
      ),
    ).rejects.toThrow('External record identity conflict');
  });

  it('rejects a stale expected source revision before applying fields', async () => {
    const context = setup({
      existingRecord: {
        personId: ids.person,
        revision: 'rev-2',
        payloadHash: 'old-hash',
      },
    });

    await expect(
      context.service.reconcile(
        ids.actor,
        ids.source,
        payload({ preferredName: 'Ada' }, 'rev-3', 'rev-1'),
      ),
    ).rejects.toThrow('Source revision conflict');
    expect(context.tx.personnelField.findMany).not.toHaveBeenCalled();
  });

  it('keeps an approved change pending while the source still sends the stored value', async () => {
    const context = setup({
      existingRecord: { personId: ids.person, revision: 'rev-1', payloadHash: 'old-hash' },
      field: { ownerSystemId: ids.source, value: 'Old' },
      pending: { id: 'request-1', requestedValue: 'Ada', status: 'PENDING_SYNC' },
    });

    await context.service.reconcile(
      ids.actor,
      ids.source,
      payload({ preferredName: 'Old' }, 'rev-2', 'rev-1'),
    );

    expect(context.tx.profileChangeRequest.update).not.toHaveBeenCalled();
    expect(context.tx.personnelChangeOutbox.update).not.toHaveBeenCalled();
    // A raised revision would turn requests that still wait for approval into conflicts.
    expect(context.tx.personnelField.upsert).not.toHaveBeenCalled();
    expect(context.tx.personnelField.updateMany).toHaveBeenCalledWith({
      where: { personId: ids.person, key: { in: ['preferredName'] } },
      data: { sourceRevision: 'rev-2' },
    });
  });

  it('compares a name without a field row with the name of the person', async () => {
    const context = setup({
      ownership: { lastName: 'SOURCE' },
      pending: {
        id: 'request-1',
        fieldKey: 'lastName',
        requestedValue: 'King',
        status: 'PENDING_SYNC',
      },
    });
    context.tx.person.findMany.mockResolvedValue([{ id: ids.person, lastName: 'Byron' }]);

    await context.service.reconcile(ids.actor, ids.source, payload({ lastName: 'Byron' }));

    expect(context.tx.profileChangeRequest.update).not.toHaveBeenCalled();
  });

  it('neither locks nor reads fields person by person for records it already has', async () => {
    const fields = { preferredName: 'Ada' };
    const context = setup({
      existingRecord: {
        personId: ids.person,
        revision: 'rev-1',
        payloadHash: reconciliationHash(fields),
      },
    });

    await context.service.reconcile(ids.actor, ids.source, payload(fields, 'rev-1', null));

    const locks = context.tx.$queryRaw.mock.calls.filter((call) =>
      String(call[0]).includes('pg_try_advisory_xact_lock(hashtextextended(key'),
    );
    expect(locks).toEqual([]);
    expect(context.tx.personnelField.updateMany).not.toHaveBeenCalled();
  });

  it('refuses the batch when one person is outside the scope', async () => {
    const context = setup();
    context.tx.$queryRaw.mockResolvedValue([{ acquired: true, id: ids.person }]);
    const record = (personId: string, externalRecordId: string) => ({
      personId,
      externalRecordId,
      expectedSourceRevision: null,
      revision: 'rev-1',
      fields: { preferredName: 'Ada' },
    });

    await expect(
      context.service.reconcile(ids.actor, ids.source, {
        records: [record(ids.person, 'a'), record(ids.otherPerson, 'b')],
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(context.tx.personnelField.upsert).not.toHaveBeenCalled();
  });

  it('refuses a second source that claims the same field', async () => {
    const context = setup();
    context.tx.hrSourceSystem.findMany.mockResolvedValue([
      { code: 'campus', ownershipProfile: { phone: 'SOURCE', address: 'CUEQ' } },
    ]);

    await expect(
      context.service.createSource(ids.actor, {
        code: 'b',
        name: 'B',
        ownershipProfile: { phone: 'SOURCE' },
      }),
    ).rejects.toMatchObject({ response: { code: 'HR_FIELD_ALREADY_OWNED' } });
    expect(context.tx.hrSourceSystem.create).not.toHaveBeenCalled();

    await context.service.createSource(ids.actor, {
      code: 'b',
      name: 'B',
      ownershipProfile: { address: 'SOURCE' },
    });
    expect(context.tx.hrSourceSystem.create).toHaveBeenCalledTimes(1);
  });

  it('names every conflicting record and its stored revision, and writes nothing', async () => {
    const context = setup();
    context.tx.externalHrRecord.findMany.mockResolvedValue([
      { externalRecordId: 'a', personId: ids.person, revision: 'rev-7', payloadHash: 'h' },
      { externalRecordId: 'b', personId: ids.otherPerson, revision: 'rev-9', payloadHash: 'h' },
    ]);
    const record = (personId: string, externalRecordId: string) => ({
      personId,
      externalRecordId,
      expectedSourceRevision: 'rev-1',
      revision: 'rev-2',
      fields: { preferredName: 'Ada' },
    });

    await expect(
      context.service.reconcile(ids.actor, ids.source, {
        records: [record(ids.person, 'a'), record(ids.otherPerson, 'b')],
      }),
    ).rejects.toMatchObject({
      response: {
        code: 'HR_RECONCILIATION_CONFLICT',
        recordConflicts: [
          { code: 'STALE_SOURCE_REVISION', externalRecordId: 'a', currentRevision: 'rev-7' },
          { code: 'STALE_SOURCE_REVISION', externalRecordId: 'b', currentRevision: 'rev-9' },
        ],
      },
    });
    expect(context.tx.personnelField.upsert).not.toHaveBeenCalled();
    expect(context.tx.externalHrRecord.upsert).not.toHaveBeenCalled();
  });

  it('names each person whose fields an import changed, without any value', async () => {
    const context = setup();
    context.tx.personnelField.findMany.mockResolvedValue(
      [ids.person, ids.otherPerson].map((personId) => ({
        personId,
        key: 'preferredName',
        ownerSystemId: ids.source,
        value: personId === ids.person ? 'Old' : 'Ada',
      })),
    );
    const record = (personId: string, externalRecordId: string) => ({
      personId,
      externalRecordId,
      expectedSourceRevision: null,
      revision: 'rev-2',
      fields: { preferredName: 'Ada' },
    });

    await context.service.reconcile(ids.actor, ids.source, {
      records: [record(ids.person, 'a'), record(ids.otherPerson, 'b')],
    });

    expect(context.audit.appendAuditMany).toHaveBeenCalledWith(
      [
        {
          actorId: ids.actor,
          action: 'PERSONNEL_FIELDS_IMPORTED',
          entityType: 'PersonnelRecord',
          entityId: ids.person,
          after: { sourceSystemId: ids.source, sourceRevision: 'rev-2', fields: ['preferredName'] },
        },
      ],
      context.tx,
    );
  });
});
