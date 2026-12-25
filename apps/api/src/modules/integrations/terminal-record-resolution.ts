/** Turns received terminal records into importable items and names those that cannot be resolved. */
import { BookingSource, type Prisma } from '@cueq/database';
import { z } from 'zod';
import { isAfterTomorrow } from '../../application/time/booking-horizon.js';
import { MAX_RUNNING_BOOKING_MS } from '../../persistence/queries/booking-overlap.js';
import type { TerminalImportResultPayload, TerminalRecord } from './terminal-contracts.js';

export type BatchOutcomes = Pick<
  TerminalImportResultPayload,
  'created' | 'completed' | 'duplicates' | 'conflictFlags' | 'unknownTimeTypes' | 'absenceNotices'
>;

/** One record with the internal ids of its person and time type. */
export type TerminalItem = {
  record: TerminalRecord;
  personId: string;
  timeTypeId: string;
  startTime: Date;
  endTime: Date | null;
  /** A switched-off type only completes or repeats what is already booked. */
  timeTypeActive: boolean;
};

export type StoredBooking = {
  id: string;
  personId: string;
  assignmentId: string;
  timeTypeId: string;
  startTime: Date;
  endTime: Date | null;
  source: BookingSource;
};

type ConflictType = BatchOutcomes['conflictFlags'][number]['type'];

export function emptyOutcomes(duplicates: number): BatchOutcomes {
  return {
    created: 0,
    completed: 0,
    duplicates,
    conflictFlags: [],
    unknownTimeTypes: [],
    absenceNotices: [],
  };
}

export function recordReference(record: TerminalRecord, personId: string | null) {
  return {
    personId,
    ...(record.personExternalId ? { personExternalId: record.personExternalId } : {}),
    startTime: record.startTime,
  };
}

/** A stored reference can carry both ids; the one in the file decides. */
function referenceKey(reference: {
  personId?: string | null;
  personExternalId?: string;
  startTime: string;
}): string {
  const { personId, personExternalId, startTime } = reference;
  return JSON.stringify([
    personExternalId ? 'external' : 'internal',
    personExternalId ?? personId,
    startTime,
  ]);
}

/** The records an earlier import of the same file skipped; everything else was final then. */
export function skippedRecords(
  records: TerminalRecord[],
  stored: Pick<BatchOutcomes, 'conflictFlags' | 'unknownTimeTypes'>,
): TerminalRecord[] {
  const skipped = new Set([...stored.conflictFlags, ...stored.unknownTimeTypes].map(referenceKey));
  return records.filter((record) => skipped.has(referenceKey(record)));
}

export function flagItem(outcomes: BatchOutcomes, item: TerminalItem, type: ConflictType) {
  outcomes.conflictFlags.push({ ...recordReference(item.record, item.personId), type });
}

/** An open booking counts as running for 16 hours, for new and for stored bookings alike. */
export function occupiedUntil(interval: { startTime: Date; endTime: Date | null }): Date {
  return interval.endTime ?? new Date(interval.startTime.getTime() + MAX_RUNNING_BOOKING_MS);
}

/** The time span of all items; callers only ask for a non-empty list. */
export function itemWindow(items: TerminalItem[]): { from: Date; to: Date } {
  return {
    from: new Date(Math.min(...items.map(({ startTime }) => startTime.getTime()))),
    to: new Date(Math.max(...items.map((item) => occupiedUntil(item).getTime()))),
  };
}

function startKey(entry: { personId: string; timeTypeId: string; startTime: Date }): string {
  return `${entry.personId}:${entry.timeTypeId}:${entry.startTime.getTime()}`;
}

/** Looks up people and time types with one query each. */
export async function resolveTerminalItems(
  tx: Prisma.TransactionClient,
  records: TerminalRecord[],
  outcomes: BatchOutcomes,
): Promise<TerminalItem[]> {
  const people = await tx.person.findMany({
    where: {
      OR: [
        { id: { in: [...new Set(records.flatMap(({ personId }) => personId ?? []))] } },
        {
          externalId: {
            in: [...new Set(records.flatMap(({ personExternalId }) => personExternalId ?? []))],
          },
        },
      ],
    },
    select: { id: true, externalId: true },
  });
  const internalIds = new Set(people.map(({ id }) => id));
  const idsByExternalId = new Map(people.map(({ id, externalId }) => [externalId, id]));
  const timeTypes = await tx.timeType.findMany({
    where: { code: { in: [...new Set(records.map(({ timeTypeCode }) => timeTypeCode))] } },
    select: { id: true, code: true, isActive: true },
  });
  const timeTypesByCode = new Map(timeTypes.map((timeType) => [timeType.code, timeType]));

  const items: TerminalItem[] = [];
  for (const record of records) {
    const personId = record.personExternalId
      ? idsByExternalId.get(record.personExternalId)
      : record.personId;
    if (!personId || !internalIds.has(personId)) {
      outcomes.conflictFlags.push({
        ...recordReference(record, record.personId ?? null),
        type: 'UNKNOWN_PERSON',
      });
      continue;
    }
    const timeType = timeTypesByCode.get(record.timeTypeCode);
    if (!timeType) {
      outcomes.unknownTimeTypes.push({
        ...recordReference(record, personId),
        timeTypeCode: record.timeTypeCode,
      });
      continue;
    }
    const startTime = new Date(record.startTime);
    const endTime = record.endTime ? new Date(record.endTime) : null;
    // A terminal with a wrong clock: the record is reported and can be sent again once it is right.
    if (isAfterTomorrow(startTime) || (endTime && isAfterTomorrow(endTime))) {
      outcomes.conflictFlags.push({
        ...recordReference(record, personId),
        type: 'IN_THE_FUTURE',
      });
      continue;
    }
    items.push({
      record,
      personId,
      timeTypeId: timeType.id,
      timeTypeActive: timeType.isActive,
      startTime,
      endTime,
    });
  }
  return withoutRepeats(items, outcomes);
}

/** A staff number and an internal id can name one punch twice; a finished record replaces its open one. */
function withoutRepeats(items: TerminalItem[], outcomes: BatchOutcomes): TerminalItem[] {
  const finished = new Set(items.filter(({ endTime }) => endTime).map(startKey));
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${startKey(item)}:${item.endTime?.getTime() ?? ''}`;
    const repeated = seen.has(key) || (!item.endTime && finished.has(startKey(item)));
    seen.add(key);
    if (repeated) outcomes.duplicates += 1;
    return !repeated;
  });
}

type NearbyBookings = {
  bookings: StoredBooking[];
  /** Imported punches as they were before a correction changed or cancelled their booking. */
  correctedPunches: Map<string, Array<{ endTime: Date | null }>>;
};

const CorrectionBeforeSchema = z.object({
  timeTypeId: z.string(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date().nullable(),
});

/** A cancelled booking is deleted, so only the entry still says whose it was. */
const CancellationSchema = z.object({ cancelled: z.literal(true), personId: z.string() });

/**
 * A correction changes the imported booking in place or, after closing, deletes it. Its audit entry
 * keeps the former times, so the punch is still recognised when a cumulative file brings it again.
 */
async function loadCorrectedPunches(
  tx: Prisma.TransactionClient,
  items: TerminalItem[],
  from: Date,
): Promise<NearbyBookings['correctedPunches']> {
  const starts = new Set(items.map(({ startTime }) => startTime.getTime()));
  const corrections = await tx.auditEntry.findMany({
    // Nobody corrects a punch before it happened.
    where: {
      action: { in: ['BOOKING_UPDATED', 'POST_CLOSE_CORRECTION_APPLIED'] },
      timestamp: { gte: from },
      entityType: 'Booking',
    },
    select: { entityId: true, before: true, after: true },
  });
  const former = corrections.flatMap(({ entityId, before }) => {
    const parsed = CorrectionBeforeSchema.safeParse(before);
    return parsed.success && starts.has(parsed.data.startTime.getTime())
      ? [{ entityId, ...parsed.data }]
      : [];
  });
  const punches: NearbyBookings['correctedPunches'] = new Map();
  if (former.length === 0) return punches;

  const imported = await tx.booking.findMany({
    where: {
      id: { in: [...new Set(former.map(({ entityId }) => entityId))] },
      personId: { in: [...new Set(items.map(({ personId }) => personId))] },
      source: BookingSource.IMPORT,
    },
    select: { id: true, personId: true },
  });
  const personIds = new Map(imported.map(({ id, personId }) => [id, personId]));
  for (const { entityId, after } of corrections) {
    const cancelled = CancellationSchema.safeParse(after);
    if (cancelled.success) personIds.set(entityId, cancelled.data.personId);
  }
  for (const { entityId, timeTypeId, startTime, endTime } of former) {
    const personId = personIds.get(entityId);
    if (!personId) continue;
    const key = startKey({ personId, timeTypeId, startTime });
    punches.set(key, [...(punches.get(key) ?? []), { endTime }]);
  }
  return punches;
}

/** Loads every booking that can overlap, repeat or be completed by one of the items. */
export async function loadNearbyBookings(
  tx: Prisma.TransactionClient,
  items: TerminalItem[],
): Promise<NearbyBookings> {
  if (items.length === 0) return { bookings: [], correctedPunches: new Map() };
  const { from, to } = itemWindow(items);
  const bookings = await tx.booking.findMany({
    where: {
      personId: { in: [...new Set(items.map(({ personId }) => personId))] },
      startTime: { lt: to },
      OR: [
        { endTime: null, startTime: { gt: new Date(from.getTime() - MAX_RUNNING_BOOKING_MS) } },
        { endTime: { gt: from } },
      ],
    },
    select: {
      id: true,
      personId: true,
      assignmentId: true,
      timeTypeId: true,
      startTime: true,
      endTime: true,
      source: true,
    },
  });
  return { bookings, correctedPunches: await loadCorrectedPunches(tx, items, from) };
}

/** An open record adds nothing to a known punch, whether that has an end by now or not. */
function repeats(item: TerminalItem, known: { endTime: Date | null }): boolean {
  return !item.endTime || item.endTime.getTime() === known.endTime?.getTime();
}

export type PendingItem = { item: TerminalItem; completes?: StoredBooking };

/** Takes out records that are already imported and links finished records to their open booking. */
export function withoutImported(
  items: TerminalItem[],
  { bookings, correctedPunches }: NearbyBookings,
  outcomes: BatchOutcomes,
): PendingItem[] {
  const imported = new Map(
    bookings
      .filter(({ source }) => source === BookingSource.IMPORT)
      .map((booking) => [startKey(booking), booking]),
  );
  const pending: PendingItem[] = [];
  for (const item of items) {
    const booking = imported.get(startKey(item));
    const corrected = correctedPunches.get(startKey(item)) ?? [];
    if ((booking && repeats(item, booking)) || corrected.some((punch) => repeats(item, punch))) {
      outcomes.duplicates += 1;
      continue;
    }
    const { assignmentId } = item.record;
    const completes =
      booking && !booking.endTime && (!assignmentId || assignmentId === booking.assignmentId);
    if (completes) pending.push({ item, completes: booking });
    else if (item.timeTypeActive) pending.push({ item });
    else {
      outcomes.unknownTimeTypes.push({
        ...recordReference(item.record, item.personId),
        timeTypeCode: item.record.timeTypeCode,
      });
    }
  }
  return pending;
}
