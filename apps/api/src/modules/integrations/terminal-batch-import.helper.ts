/** Transaction-scoped terminal batch ingestion workflow. */
import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { Prisma, Role } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import type { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';
import {
  lockPersonWrites,
  lockTerminalIngestion,
} from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import {
  TerminalImportResultPayloadSchema,
  TerminalSyncBatchSchema,
  type TerminalFileMetrics,
  type TerminalSyncBatchInput,
} from './terminal-contracts.js';
import {
  createTerminalIngestionChecksum,
  normalizeTerminalRecords,
} from './terminal-import-normalization.js';
import { writeTerminalBookings, type EmployedItem } from './terminal-booking-writer.js';
import {
  emptyOutcomes,
  flagItem,
  loadNearbyBookings,
  resolveTerminalItems,
  skippedRecords,
  withoutImported,
  type BatchOutcomes,
  type PendingItem,
} from './terminal-record-resolution.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';

export type TerminalBatchImportDependencies = {
  prisma: PrismaService;
  auditHelper: AuditHelper;
  eventOutboxHelper: EventOutboxHelper;
  closingLockHelper: ClosingLockHelper;
  assignmentHelper: AssignmentHelper;
};

/** HR or an administrator, or the gateway itself, which has no role. */
export type TerminalBatchImporter = { id: string; role?: Role };

type BatchContext = {
  actorId: string;
  role: Role | undefined;
  parsed: TerminalSyncBatchInput;
  ingestionChecksum: string;
};

// Only heartbeats prove the device is alive, so an import never sets lastSeenAt.
async function requireTerminalDevice(tx: Prisma.TransactionClient, terminalId: string) {
  const device = await tx.terminalDevice.findUnique({ where: { terminalId } });
  if (!device?.isActive) {
    throw new NotFoundException({
      code: 'TERMINAL_NOT_REGISTERED',
      message:
        'This terminal is not registered or not active. Ask an administrator to register it, or check the terminal id.',
    });
  }
  return device;
}

function resolveEmployments(
  tx: Prisma.TransactionClient,
  assignmentHelper: AssignmentHelper,
  pending: PendingItem[],
) {
  return assignmentHelper.resolveIntervals(
    pending.map(({ item, completes }) => ({
      personId: item.personId,
      from: item.startTime,
      to: item.endTime ?? undefined,
      assignmentId: item.record.assignmentId ?? completes?.assignmentId,
      termsAtStart: true,
    })),
    tx,
  );
}

function employmentFlag(error: HttpException): BatchOutcomes['conflictFlags'][number]['type'] {
  if (error instanceof NotFoundException) return 'NO_ASSIGNMENT';
  const code: unknown = Reflect.get(Object(error.getResponse()), 'code');
  if (code === 'ASSIGNMENT_NOT_EFFECTIVE') return 'NO_ASSIGNMENT';
  return code === 'ASSIGNMENT_REQUIRED' ? 'ASSIGNMENT_REQUIRED' : 'TERMS_CHANGE';
}

/** Flags records without one appointment and one set of terms, and records in a locked month. */
async function employableItems(
  tx: Prisma.TransactionClient,
  dependencies: TerminalBatchImportDependencies,
  context: BatchContext,
  pending: PendingItem[],
  outcomes: BatchOutcomes,
): Promise<EmployedItem[]> {
  const employments = await resolveEmployments(tx, dependencies.assignmentHelper, pending);
  const employed: EmployedItem[] = [];
  pending.forEach((entry, index) => {
    const employment = employments[index];
    if (!employment) throw new Error('Resolved terminal appointment is missing.');
    if (employment instanceof HttpException) {
      flagItem(outcomes, entry.item, employmentFlag(employment));
    } else {
      employed.push({ ...entry, employment });
    }
  });

  const attempts = employed.map(({ item, employment }) => ({
    actorId: context.actorId,
    organizationUnitId: employment.organizationUnitId,
    from: item.startTime,
    to: item.endTime ?? item.startTime,
    attemptedAction: 'TERMINAL_BATCH_IMPORT',
    entityType: 'TerminalSyncBatch',
    entityId: `${context.parsed.terminalId}:${context.ingestionChecksum}`,
  }));
  const lockedPeriods =
    await dependencies.closingLockHelper.lockedClosingPeriodsForRangesInTransaction(attempts, tx);

  // The result names every record; the audit trail gets one entry per locked period.
  const audited = new Set<string>();
  for (const [attempt, period] of lockedPeriods) {
    if (audited.has(period.id)) continue;
    audited.add(period.id);
    await dependencies.closingLockHelper.auditBlockedAttempt(attempt, period, tx);
  }
  return employed.filter(({ item }, index) => {
    const attempt = attempts[index];
    const isLocked = attempt !== undefined && lockedPeriods.has(attempt);
    if (isLocked) flagItem(outcomes, item, 'CLOSING_LOCKED');
    return !isLocked;
  });
}

/** The appointment decided the closing check, so a change since then needs a new import. */
async function assertEmploymentsUnchanged(
  tx: Prisma.TransactionClient,
  assignmentHelper: AssignmentHelper,
  employed: EmployedItem[],
): Promise<void> {
  const current = await resolveEmployments(tx, assignmentHelper, employed);
  const isUnchanged = (before: ResolvedEmployment, now: (typeof current)[number] | undefined) =>
    now !== undefined &&
    !(now instanceof HttpException) &&
    assignmentHelper.isSameEmployment(now, before);
  if (!employed.every(({ employment }, index) => isUnchanged(employment, current[index]))) {
    throw new ConflictException({
      code: 'ASSIGNMENT_CHANGED',
      message: 'Terminal record appointment changed; retry the import.',
      retryable: true,
    });
  }
}

async function storeReceipt(
  tx: Prisma.TransactionClient,
  dependencies: TerminalBatchImportDependencies,
  context: BatchContext,
  terminalDeviceId: string,
  existingBatchId: string | undefined,
  fileMetrics: TerminalFileMetrics | undefined,
  outcomes: BatchOutcomes,
  bookingIds: { createdBookingIds: string[]; completedBookingIds: string[] },
) {
  const { actorId, parsed, ingestionChecksum } = context;
  const resultPayload = TerminalImportResultPayloadSchema.parse({
    totalRecords: parsed.records.length,
    ...fileMetrics,
    ...outcomes,
    sorted: true,
    ingestionChecksum,
  });
  const batch = existingBatchId
    ? await tx.terminalSyncBatch.update({
        where: { id: existingBatchId },
        data: { resultPayload: resultPayload as Prisma.InputJsonValue },
      })
    : await tx.terminalSyncBatch.create({
        data: {
          terminalId: parsed.terminalId,
          terminalDeviceId,
          sourceFile: parsed.sourceFile,
          importedById: actorId,
          rawPayload: parsed as Prisma.InputJsonValue,
          resultPayload: resultPayload as Prisma.InputJsonValue,
          ingestionChecksum,
        },
      });

  await dependencies.auditHelper.appendAudit(
    {
      actorId,
      action: 'TERMINAL_BATCH_IMPORTED',
      entityType: 'TerminalSyncBatch',
      entityId: batch.id,
      after: {
        terminalId: parsed.terminalId,
        ...outcomes,
        ...bookingIds,
        repeated: existingBatchId !== undefined,
        ingestionChecksum,
      },
      reason: context.role ? `Imported by role ${context.role}` : 'Sent by the terminal gateway',
      automatic: !context.role,
    },
    tx,
  );

  return { batchId: batch.id, terminalId: parsed.terminalId, ...resultPayload };
}

/**
 * Imports a terminal batch in one transaction. A record that cannot be imported is reported and
 * never rejects the batch; only lock conflicts and a changed appointment fail it, and can be retried.
 */
export function importTerminalBatch(
  dependencies: TerminalBatchImportDependencies,
  importer: TerminalBatchImporter,
  payload: unknown,
  fileMetrics?: TerminalFileMetrics,
) {
  const parsed = parseRequest(TerminalSyncBatchSchema, payload) as TerminalSyncBatchInput;
  const { canonicalRecords, duplicateRecordsInPayload } = normalizeTerminalRecords(parsed.records);
  const ingestionChecksum = createTerminalIngestionChecksum(parsed.terminalId, canonicalRecords);
  const { id: actorId, role } = importer;
  const context: BatchContext = { actorId, role, parsed, ingestionChecksum };

  return dependencies.prisma.$transaction(async (tx) => {
    await lockTerminalIngestion(tx, parsed.terminalId, ingestionChecksum);
    const terminalDevice = await requireTerminalDevice(tx, parsed.terminalId);

    const existingBatch = await tx.terminalSyncBatch.findUnique({
      where: {
        terminalId_ingestionChecksum: { terminalId: parsed.terminalId, ingestionChecksum },
      },
    });
    let records = canonicalRecords;
    if (existingBatch) {
      const storedResult = TerminalImportResultPayloadSchema.parse(existingBatch.resultPayload);
      // Skipped records may be importable by now, so only a complete result is final.
      if (storedResult.conflictFlags.length === 0 && storedResult.unknownTimeTypes.length === 0) {
        return {
          batchId: existingBatch.id,
          terminalId: existingBatch.terminalId,
          ...storedResult,
          created: 0,
          completed: 0,
          duplicates: storedResult.duplicates + storedResult.created + storedResult.completed,
        };
      }
      // The others were imported once; a correction may have changed their bookings since.
      records = skippedRecords(canonicalRecords, storedResult);
    }

    const outcomes = emptyOutcomes(
      duplicateRecordsInPayload + canonicalRecords.length - records.length,
    );
    const items = await resolveTerminalItems(tx, records, outcomes);
    const pending = withoutImported(items, await loadNearbyBookings(tx, items), outcomes);
    const employed = await employableItems(tx, dependencies, context, pending, outcomes);

    await lockPersonWrites(
      tx,
      employed.map(({ item }) => item.personId),
    );
    await assertEmploymentsUnchanged(tx, dependencies.assignmentHelper, employed);
    // Read again under the locks: a booking may have been written since the first look.
    const lockedItems = employed.map(({ item }) => item);
    const nearby = await loadNearbyBookings(tx, lockedItems);
    const employments = new Map(employed.map(({ item, employment }) => [item, employment]));
    const entries = withoutImported(lockedItems, nearby, outcomes).flatMap((entry) => {
      const employment = employments.get(entry.item);
      return employment ? [{ ...entry, employment }] : [];
    });
    const bookingIds = await writeTerminalBookings(
      tx,
      dependencies,
      actorId,
      entries,
      nearby.bookings,
      outcomes,
    );
    return storeReceipt(
      tx,
      dependencies,
      context,
      terminalDevice.id,
      existingBatch?.id,
      fileMetrics,
      outcomes,
      bookingIds,
    );
  }, LONG_TRANSACTION_OPTIONS);
}
