/** Checks resolved terminal records against absences and bookings and writes the accepted ones. */
import { BookingSource, type Prisma } from '@cueq/database';
import { absenceAppliesTo, allowsWorkDuringAbsence } from '@cueq/domain';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { addDays, berlinMidnight } from '../attendance/public.js';
import type { ResolvedEmployment } from '../people/public.js';
import {
  flagItem,
  itemWindow,
  occupiedUntil,
  recordReference,
  type BatchOutcomes,
  type PendingItem,
  type StoredBooking,
  type TerminalItem,
} from './terminal-record-resolution.js';

const DAY_MS = 86_400_000;

export type EmployedItem = PendingItem & { employment: ResolvedEmployment };

type AbsenceInterval = {
  type: Prisma.AbsenceGetPayload<object>['type'];
  assignmentId: string;
  start: Date;
  end: Date;
};

type Writers = { auditHelper: AuditHelper; eventOutboxHelper: EventOutboxHelper };

/** A punch during these is imported and reported, see allowsWorkDuringAbsence. */
function isWorkingAbsence(type: AbsenceInterval['type']): type is 'SICK' | 'TRAVEL' | 'TRAINING' {
  return allowsWorkDuringAbsence(type);
}

/** Absences are calendar dates in Berlin with an inclusive last day. */
async function loadAbsences(tx: Prisma.TransactionClient, items: TerminalItem[]) {
  const { from, to } = itemWindow(items);
  const absences = await tx.absence.findMany({
    where: {
      personId: { in: [...new Set(items.map(({ personId }) => personId))] },
      status: 'APPROVED',
      // Dates are stored as UTC midnight; a day on each side covers the difference to Berlin.
      startDate: { lt: new Date(to.getTime() + DAY_MS) },
      endDate: { gt: new Date(from.getTime() - 2 * DAY_MS) },
    },
    select: {
      personId: true,
      assignmentId: true,
      type: true,
      startDate: true,
      endDate: true,
    },
  });
  const byPerson = new Map<string, AbsenceInterval[]>();
  for (const { personId, assignmentId, type, startDate, endDate } of absences) {
    const interval = {
      type,
      assignmentId,
      start: berlinMidnight(startDate.toISOString().slice(0, 10)),
      end: berlinMidnight(addDays(endDate.toISOString().slice(0, 10), 1)),
    };
    byPerson.set(personId, [...(byPerson.get(personId) ?? []), interval]);
  }
  return byPerson;
}

function touchesAbsence({ startTime, endTime }: TerminalItem, absence: AbsenceInterval) {
  return (
    absence.end > startTime &&
    (endTime ? absence.start < endTime : absence.start.getTime() <= startTime.getTime())
  );
}

/** Call-outs recorded for these people around the punches, with their own bookings. */
function loadDeployments(tx: Prisma.TransactionClient, items: TerminalItem[]) {
  const { from, to } = itemWindow(items);
  return tx.onCallDeployment.findMany({
    where: {
      personId: { in: [...new Set(items.map(({ personId }) => personId))] },
      startTime: { lt: to },
      endTime: { gt: from },
    },
    select: { personId: true, startTime: true, endTime: true },
  });
}

/** Runs under the write locks of all people in `entries`; earlier records count for later ones. */
export async function writeTerminalBookings(
  tx: Prisma.TransactionClient,
  writers: Writers,
  actorId: string,
  entries: EmployedItem[],
  storedBookings: StoredBooking[],
  outcomes: BatchOutcomes,
): Promise<{ createdBookingIds: string[]; completedBookingIds: string[] }> {
  if (entries.length === 0) return { createdBookingIds: [], completedBookingIds: [] };
  const absences = await loadAbsences(
    tx,
    entries.map(({ item }) => item),
  );
  const deployments = await loadDeployments(
    tx,
    entries.map(({ item }) => item),
  );
  const coveredByDeployment = ({ personId, startTime, endTime }: TerminalItem) =>
    deployments.some(
      (deployment) =>
        deployment.personId === personId &&
        startTime >= deployment.startTime &&
        (endTime ? endTime <= deployment.endTime : startTime < deployment.endTime),
    );
  type Occupied = { id?: string; startTime: Date; endTime: Date | null };
  const occupiedByPerson = new Map<string, Occupied[]>();
  for (const booking of storedBookings) {
    const occupied = occupiedByPerson.get(booking.personId);
    if (occupied) occupied.push({ ...booking });
    else occupiedByPerson.set(booking.personId, [{ ...booking }]);
  }

  const accepted: EmployedItem[] = [];
  for (const entry of entries) {
    const { item, completes } = entry;
    const touched = (absences.get(item.personId) ?? []).filter(
      (absence) =>
        absenceAppliesTo(absence, entry.employment.assignment.id) && touchesAbsence(item, absence),
    );
    if (touched.some(({ type }) => !isWorkingAbsence(type))) {
      flagItem(outcomes, item, 'ABSENCE_CONFLICT');
      continue;
    }

    const occupied = occupiedByPerson.get(item.personId) ?? [];
    // Once an earlier record of this run has closed the booking, it counts like any other.
    const others = occupied.filter(
      ({ id, endTime }) => !completes || id !== completes.id || endTime !== null,
    );
    if (
      others.some(
        (other) => other.startTime < occupiedUntil(item) && occupiedUntil(other) > item.startTime,
      )
    ) {
      flagItem(
        outcomes,
        item,
        coveredByDeployment(item) ? 'COVERED_BY_DEPLOYMENT' : 'BOOKING_OVERLAP',
      );
      continue;
    }

    for (const { type } of touched) {
      if (isWorkingAbsence(type)) {
        outcomes.absenceNotices.push({
          ...recordReference(item.record, item.personId),
          absenceType: type,
        });
      }
    }
    occupiedByPerson.set(item.personId, [
      ...others,
      { id: completes?.id, startTime: item.startTime, endTime: item.endTime },
    ]);
    accepted.push(entry);
  }

  const createdBookingIds = await createBookings(tx, writers, accepted);
  const completedBookingIds = await completeBookings(tx, writers, actorId, accepted);
  outcomes.created = createdBookingIds.length;
  outcomes.completed = completedBookingIds.length;
  return { createdBookingIds, completedBookingIds };
}

async function createBookings(
  tx: Prisma.TransactionClient,
  { eventOutboxHelper }: Writers,
  accepted: EmployedItem[],
): Promise<string[]> {
  const added = accepted.filter(({ completes }) => !completes);
  if (added.length === 0) return [];
  const created = await tx.booking.createManyAndReturn({
    data: added.map(({ item, employment }) => ({
      personId: item.personId,
      assignmentId: employment.assignment.id,
      timeTypeId: item.timeTypeId,
      startTime: item.startTime,
      endTime: item.endTime,
      source: BookingSource.IMPORT,
      note: item.record.note,
    })),
    select: { id: true, personId: true, assignmentId: true, timeTypeId: true },
  });
  const codes = new Map(added.map(({ item }) => [item.timeTypeId, item.record.timeTypeCode]));
  await eventOutboxHelper.enqueueDomainEvents(
    created.map(({ id, personId, assignmentId, timeTypeId }) => ({
      eventType: 'booking.created' as const,
      aggregateType: 'Booking',
      aggregateId: id,
      payload: {
        personId,
        assignmentId,
        timeTypeCode: codes.get(timeTypeId),
        source: BookingSource.IMPORT,
      },
    })),
    tx,
  );
  return created.map(({ id }) => id);
}

async function completeBookings(
  tx: Prisma.TransactionClient,
  { auditHelper, eventOutboxHelper }: Writers,
  actorId: string,
  accepted: EmployedItem[],
): Promise<string[]> {
  const completions = accepted.flatMap(({ item, completes }) =>
    completes && item.endTime ? [{ item, booking: completes, endTime: item.endTime }] : [],
  );
  for (const { item, booking, endTime } of completions) {
    await tx.booking.update({
      where: { id: booking.id },
      data: { endTime, ...(item.record.note ? { note: item.record.note } : {}) },
    });
    await auditHelper.appendAudit(
      {
        actorId,
        action: 'BOOKING_ENDED',
        entityType: 'Booking',
        entityId: booking.id,
        before: { endTime: null },
        after: {
          personId: booking.personId,
          endTime: endTime.toISOString(),
          source: BookingSource.IMPORT,
        },
        automatic: actorId.startsWith('system:'),
      },
      tx,
    );
  }
  await eventOutboxHelper.enqueueDomainEvents(
    completions.map(({ item, booking }) => ({
      eventType: 'booking.ended' as const,
      aggregateType: 'Booking',
      aggregateId: booking.id,
      payload: {
        personId: booking.personId,
        assignmentId: booking.assignmentId,
        timeTypeCode: item.record.timeTypeCode,
        source: BookingSource.IMPORT,
      },
    })),
    tx,
  );
  return completions.map(({ booking }) => booking.id);
}
