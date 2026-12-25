import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
/** Atomic generic HR reconciliation; source revisions never imply field ownership. */
import { reconciliationHash } from './reconciliation-hash.js';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import { CreateHrSourceSchema, ReconcilePersonnelSchema, type HrCapability } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import {
  lockPersonWrites,
  lockHrSourceWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { AuditHelper } from '../audit/public.js';
import { CapabilityHelper } from './capability.helper.js';
import { assertPersonnelScopes } from './personnel-scope.js';
import { personNames } from './person-names.js';

@Injectable()
export class PersonnelReconciliationService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CapabilityHelper) private readonly capabilities: CapabilityHelper,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  async assertGlobal(
    actorId: string,
    tx: Pick<Prisma.TransactionClient, 'capabilityGrant' | 'defaultCapability' | 'person'> = this
      .prisma,
    capability: HrCapability = 'hr.reconcile',
  ) {
    await this.capabilities.assert(actorId, capability, {}, tx);
  }

  async createSource(actorId: string, payload: unknown) {
    const input = parseRequest(CreateHrSourceSchema, payload);
    return this.prisma.$transaction(async (tx) => {
      await this.assertGlobal(actorId, tx);
      await lockHrSourceWrites(tx, 'registry');
      await assertFieldsUnclaimed(tx, input.ownershipProfile);
      const source = await tx.hrSourceSystem.create({ data: input });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'HR_SOURCE_REGISTERED',
          entityType: 'HrSourceSystem',
          entityId: source.id,
          after: { code: source.code },
        },
        tx,
      );
      return source;
    });
  }

  async reconcile(actorId: string, sourceSystemId: string, payload: unknown) {
    const input = parseRequest(ReconcilePersonnelSchema, payload);
    if (
      new Set(input.records.map((r) => r.personId)).size !== input.records.length ||
      new Set(input.records.map((r) => r.externalRecordId)).size !== input.records.length
    ) {
      throw new ConflictException('Each person and external record may occur only once per batch.');
    }
    return this.prisma.$transaction(
      async (tx) => {
        await this.assertGlobal(actorId, tx);
        await lockHrSourceWrites(tx, sourceSystemId);
        const source = await tx.hrSourceSystem.findUnique({ where: { id: sourceSystemId } });
        if (!source) throw new NotFoundException('Source system not found.');
        const ownership = CreateHrSourceSchema.shape.ownershipProfile.parse(
          source.ownershipProfile,
        );
        const stored = await storedRecords(tx, sourceSystemId, input.records);
        const revisions = new Map(stored.map((r) => [r.externalRecordId, r.revision]));
        // Only these are written, so only these people are locked.
        const due = input.records.filter((r) => revisions.get(r.externalRecordId) !== r.revision);
        await lockPersonWrites(
          tx,
          due.map((r) => r.personId),
        );
        await assertPersonnelScopes(
          tx,
          actorId,
          'hr.reconcile',
          input.records.map((r) => r.personId),
        );
        assertNoConflicts(input.records, stored);
        const current = await currentValues(tx, sourceSystemId, due);
        const results: Array<{
          personId: string;
          status: 'APPLIED' | 'UNCHANGED';
          appliedFields: number;
          ignoredFields: number;
        }> = [];
        const perPerson: Parameters<AuditHelper['appendAuditMany']>[0] = [];
        for (const record of input.records) {
          const { changed, ...result } =
            revisions.get(record.externalRecordId) === record.revision
              ? unchangedRecord(record.personId)
              : await reconcileRecord(tx, sourceSystemId, ownership, record, current);
          results.push(result);
          if (changed.length)
            perPerson.push({
              actorId,
              action: 'PERSONNEL_FIELDS_IMPORTED',
              entityType: 'PersonnelRecord',
              entityId: record.personId,
              after: { sourceSystemId, sourceRevision: record.revision, fields: changed },
            });
        }
        await this.audit.appendAudit(
          {
            actorId,
            action: 'PERSONNEL_RECONCILED',
            entityType: 'HrSourceSystem',
            entityId: sourceSystemId,
            after: {
              records: input.records.length,
              appliedFields: results.reduce((sum, r) => sum + r.appliedFields, 0),
            },
          },
          tx,
        );
        await this.audit.appendAuditMany(perPerson, tx);
        const names = await personNames(
          tx,
          results.map((r) => r.personId),
        );
        return {
          items: results.map((r) => ({ ...r, personName: names.get(r.personId) ?? '' })),
        };
      },
      { timeout: 30_000 },
    );
  }
}

/** Each field has at most one source; otherwise the first one to deliver would win per person. */
async function assertFieldsUnclaimed(
  tx: Prisma.TransactionClient,
  profile: Partial<Record<string, 'CUEQ' | 'SOURCE'>>,
) {
  const sources = await tx.hrSourceSystem.findMany({
    select: { code: true, ownershipProfile: true },
  });
  for (const source of sources) {
    const claimed = source.ownershipProfile as Partial<Record<string, string>>;
    const keys = Object.keys(profile).filter(
      (key) => profile[key] === 'SOURCE' && claimed[key] === 'SOURCE',
    );
    if (keys.length)
      throw new ConflictException({
        code: 'HR_FIELD_ALREADY_OWNED',
        message: `The source "${source.code}" already owns ${keys.join(', ')}. Register these fields as owned by cueq or leave them out.`,
      });
  }
}

type StoredRecord = Prisma.ExternalHrRecordGetPayload<object>;

function storedRecords(
  tx: Prisma.TransactionClient,
  sourceSystemId: string,
  records: ReconciliationRecord[],
) {
  return tx.externalHrRecord.findMany({
    where: {
      sourceSystemId,
      OR: [
        { externalRecordId: { in: records.map((r) => r.externalRecordId) } },
        { personId: { in: records.map((r) => r.personId) } },
      ],
    },
  });
}

/** Checks every record before the first write, so that one answer names all conflicts. */
function assertNoConflicts(records: ReconciliationRecord[], stored: StoredRecord[]) {
  const byExternalId = new Map(stored.map((r) => [r.externalRecordId, r]));
  const byPerson = new Map(stored.map((r) => [r.personId, r]));
  const conflicts = records.flatMap((record) => {
    const conflict = recordConflict(
      record,
      byExternalId.get(record.externalRecordId),
      byPerson.get(record.personId),
    );
    return conflict ? [{ externalRecordId: record.externalRecordId, ...conflict }] : [];
  });
  if (conflicts.length)
    throw new ConflictException({
      code: 'HR_RECONCILIATION_CONFLICT',
      message:
        conflicts.length === 1
          ? conflicts[0]?.message
          : `${conflicts.length} records conflict, so nothing was imported. Correct all of them and send the batch again.`,
      recordConflicts: conflicts,
    });
}

function recordConflict(
  record: ReconciliationRecord,
  existing: StoredRecord | undefined,
  bound: StoredRecord | undefined,
) {
  const currentRevision = existing?.revision ?? null;
  if (!existing && bound)
    return {
      code: 'PERSON_ALREADY_BOUND',
      currentRevision: bound.revision,
      message: 'Person already has a different record in this source.',
    };
  if (existing && existing.personId !== record.personId)
    return {
      code: 'EXTERNAL_RECORD_IDENTITY',
      currentRevision,
      message: 'External record identity conflict.',
    };
  if (existing?.revision === record.revision)
    return existing.payloadHash === reconciliationHash(record.fields)
      ? null
      : {
          code: 'REVISION_CONTENT_MISMATCH',
          currentRevision,
          message: 'A source revision cannot describe different content.',
        };
  if (currentRevision !== record.expectedSourceRevision)
    return {
      code: 'STALE_SOURCE_REVISION',
      currentRevision,
      message: 'Source revision conflict. Reload before reconciling.',
    };
  return null;
}

type ReconciliationRecord = ReturnType<typeof ReconcilePersonnelSchema.parse>['records'][number];
type OwnershipProfile = ReturnType<typeof CreateHrSourceSchema.parse>['ownershipProfile'];
type CurrentValues = Awaited<ReturnType<typeof currentValues>>;
const fieldOf = (personId: string, key: string) => `${personId}:${key}`;

/** The fields, names and open requests of everyone who is written, with one query each. */
async function currentValues(
  tx: Prisma.TransactionClient,
  sourceSystemId: string,
  records: ReconciliationRecord[],
) {
  const personId = { in: records.map((r) => r.personId) };
  const fields = await tx.personnelField.findMany({ where: { personId } });
  const names = await tx.person.findMany({
    where: { id: personId },
    select: { id: true, firstName: true, lastName: true },
  });
  const pending = await tx.profileChangeRequest.findMany({
    where: { personId, ownerSystemId: sourceSystemId, status: 'PENDING_SYNC' },
  });
  return {
    fields: new Map(fields.map((field) => [fieldOf(field.personId, field.key), field])),
    names: new Map(names.map((person) => [person.id, person])),
    // One active request per person/field is serialized by the shared person lock.
    pending: new Map(pending.map((r) => [fieldOf(r.personId, r.fieldKey), r])),
  };
}

function unchangedRecord(personId: string) {
  return {
    personId,
    status: 'UNCHANGED' as const,
    appliedFields: 0,
    ignoredFields: 0,
    changed: [] as string[],
  };
}

async function reconcileRecord(
  tx: Prisma.TransactionClient,
  sourceSystemId: string,
  ownership: OwnershipProfile,
  record: ReconciliationRecord,
  current: CurrentValues,
) {
  const hash = reconciliationHash(record.fields);
  let appliedFields = 0;
  let ignoredFields = 0;
  const changed: string[] = [];
  const confirmed: string[] = [];
  for (const [key, value] of Object.entries(record.fields)) {
    if (value === undefined) continue;
    const field = current.fields.get(fieldOf(record.personId, key));
    if (
      !sourceOwnsField(
        ownership[key as keyof typeof ownership],
        field?.ownerSystemId,
        sourceSystemId,
      )
    ) {
      ignoredFields += 1;
      continue;
    }
    const applied = await applySourceField(tx, sourceSystemId, record, key, value, current);
    if (applied === 'CHANGED') changed.push(key);
    if (applied === 'CONFIRMED') confirmed.push(key);
    appliedFields += 1;
  }
  // The values stand as they are, so one statement records the revision for all of them.
  if (confirmed.length)
    await tx.personnelField.updateMany({
      where: { personId: record.personId, key: { in: confirmed } },
      data: { sourceRevision: record.revision },
    });
  await tx.externalHrRecord.upsert({
    where: {
      sourceSystemId_externalRecordId: {
        sourceSystemId,
        externalRecordId: record.externalRecordId,
      },
    },
    create: {
      sourceSystemId,
      externalRecordId: record.externalRecordId,
      personId: record.personId,
      revision: record.revision,
      payloadHash: hash,
    },
    update: { revision: record.revision, payloadHash: hash },
  });
  return {
    personId: record.personId,
    status: 'APPLIED' as const,
    appliedFields,
    ignoredFields,
    changed,
  };
}

/** 'CONFIRMED' is a stored field with the same value; the caller writes its revision. */
async function applySourceField(
  tx: Prisma.TransactionClient,
  sourceSystemId: string,
  record: ReconciliationRecord,
  key: string,
  value: string | null,
  current: CurrentValues,
) {
  const field = current.fields.get(fieldOf(record.personId, key));
  const isName = key === 'firstName' || key === 'lastName';
  const name = isName ? current.names.get(record.personId)?.[key] : undefined;
  // A name without a field row is still stored, on the person.
  const stored = field ? field.value : name;
  const changed = stored !== value;
  if (changed || !field)
    await tx.personnelField.upsert({
      where: { personId_key: { personId: record.personId, key } },
      create: {
        personId: record.personId,
        key,
        value: value ?? Prisma.JsonNull,
        ownerSystemId: sourceSystemId,
        sourceRevision: record.revision,
      },
      update: {
        value: value ?? Prisma.JsonNull,
        sourceRevision: record.revision,
        // Open requests are checked against the revision, so only a new value raises it.
        ...(changed ? { revision: { increment: 1 } } : {}),
      },
    });
  if (isName && name !== value)
    await tx.person.update({ where: { id: record.personId }, data: { [key]: value as string } });
  await settleRequest(
    tx,
    record,
    value,
    changed,
    current.pending.get(fieldOf(record.personId, key)),
  );
  if (changed) return 'CHANGED';
  return field ? 'CONFIRMED' : 'CREATED';
}

async function settleRequest(
  tx: Prisma.TransactionClient,
  record: ReconciliationRecord,
  value: string | null,
  changed: boolean,
  pending: { id: string; requestedValue: unknown } | undefined,
) {
  // The source still sends what it had before: it has not applied the change yet.
  if (!pending || (!changed && pending.requestedValue !== value)) return;
  const status = pending.requestedValue === value ? 'APPLIED' : 'CONFLICT';
  await tx.profileChangeRequest.update({
    where: { id: pending.id },
    data: { status, resolvedAt: new Date() },
  });
  await tx.personnelChangeOutbox.update({
    where: { requestId: pending.id },
    data: { status, acknowledgedAt: new Date(), acknowledgedRevision: record.revision },
  });
}

function sourceOwnsField(
  ownership: string | undefined,
  fieldOwner: string | null | undefined,
  sourceSystemId: string,
) {
  return ownership === 'SOURCE' && (fieldOwner === undefined || fieldOwner === sourceSystemId);
}
