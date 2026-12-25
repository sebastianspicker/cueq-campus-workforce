/** Performs one fully transaction-local booking creation in its established serial order. */
import { ConflictException } from '@nestjs/common';
import { type BookingSource, type Prisma } from '@cueq/database';
import type { CreateBooking } from '@cueq/contracts';
import { absenceAppliesTo, allowsWorkDuringAbsence } from '@cueq/domain';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';
import { requireActiveTimeType } from './active-time-type.js';
import { berlinDate } from './berlin-day.js';

type AuditWriter = {
  appendAudit: (
    input: {
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      after?: Prisma.JsonValue;
      reason?: string;
    },
    tx: Prisma.TransactionClient,
  ) => Promise<unknown>;
};

type EventOutboxWriter = {
  enqueueDomainEvent: (
    input: {
      eventType: 'booking.created';
      aggregateType: string;
      aggregateId: string;
      payload: Record<string, unknown>;
    },
    tx: Prisma.TransactionClient,
  ) => Promise<unknown>;
};

const DAY_MS = 86_400_000;

type BookingWithTimeType = Prisma.BookingGetPayload<{ include: { timeType: true } }>;

/** The Berlin days a booking touches, as UTC midnights like the days of absences. */
function bookedDays({ startTime, endTime }: { startTime: Date; endTime: Date | null }): number[] {
  const first = Date.parse(berlinDate(startTime));
  const last = endTime ? Date.parse(berlinDate(new Date(endTime.getTime() - 1))) : first;
  return Array.from(
    { length: Math.max(last - first, 0) / DAY_MS + 1 },
    (_, i) => first + i * DAY_MS,
  );
}

/**
 * The same rule as for terminal punches: nobody books work while off. A correction may leave a
 * booking on days it already touches, so a night shift into the first day of leave stays correctable.
 */
export async function assertNoAbsenceForbidsWork(
  tx: Prisma.TransactionClient,
  booking: { personId: string; assignmentId: string; startTime: Date; endTime: Date | null },
  stored?: { startTime: Date; endTime: Date | null },
): Promise<void> {
  const { personId, assignmentId } = booking;
  const known = new Set(stored && bookedDays(stored));
  const days = bookedDays(booking).filter((day) => !known.has(day));
  if (!days.length) return;
  const absences = await tx.absence.findMany({
    where: {
      personId,
      status: 'APPROVED',
      OR: days.map((day) => ({
        startDate: { lte: new Date(day) },
        endDate: { gte: new Date(day) },
      })),
    },
    select: { type: true, assignmentId: true },
  });
  if (
    absences.some(
      (absence) =>
        absenceAppliesTo(absence, assignmentId) && !allowsWorkDuringAbsence(absence.type),
    )
  ) {
    throw new ConflictException({
      code: 'ABSENCE_CONFLICT',
      message:
        'Leave is approved for this day. Take the day out of the leave before recording work on it.',
    });
  }
}

export async function writeBookingCreation(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    parsed: CreateBooking;
    resolved: ResolvedEmployment;
    startTime: Date;
    endTime: Date | null;
    from: Date;
    assignmentHelper: Pick<AssignmentHelper, 'assertUnchanged'>;
    assertClosingUnlocked: (tx: Prisma.TransactionClient) => Promise<void>;
    auditHelper: AuditWriter;
    eventOutboxHelper: EventOutboxWriter;
    /** The approved request behind this booking. */
    request?: { workflowId: string; reason?: string };
  },
): Promise<BookingWithTimeType> {
  const {
    actorId,
    parsed,
    resolved,
    startTime,
    endTime,
    from,
    assignmentHelper,
    assertClosingUnlocked,
    auditHelper,
    eventOutboxHelper,
    request,
  } = input;

  assertNotAfterTomorrow(startTime, endTime);
  await assertClosingUnlocked(tx);
  await lockPersonWrites(tx, [parsed.personId]);
  const current = await assignmentHelper.assertUnchanged(
    tx,
    resolved,
    startTime,
    endTime ?? undefined,
  );

  const overlap = await tx.booking.findFirst({
    where: bookingOverlapWhere({
      personId: parsed.personId,
      startTime: from,
      endTime,
    }),
  });
  if (overlap) {
    throw new ConflictException('Booking overlaps with existing booking.');
  }

  await assertNoAbsenceForbidsWork(tx, {
    personId: parsed.personId,
    assignmentId: current.assignment.id,
    startTime,
    endTime,
  });
  await requireActiveTimeType(tx, parsed.timeTypeId);

  if (parsed.shiftId) {
    const shiftAssignment = await tx.shiftAssignment.findUnique({
      where: { shiftId_personId: { shiftId: parsed.shiftId, personId: parsed.personId } },
      select: { assignmentId: true },
    });
    if (!shiftAssignment || shiftAssignment.assignmentId !== current.assignment.id) {
      throw new ConflictException('Booking shift does not belong to the selected appointment.');
    }
  }

  const booking = await tx.booking.create({
    data: {
      personId: parsed.personId,
      assignmentId: current.assignment.id,
      timeTypeId: parsed.timeTypeId,
      startTime,
      endTime,
      source: parsed.source as BookingSource,
      note: parsed.note,
      shiftId: parsed.shiftId,
    },
    include: { timeType: true },
  });

  await auditHelper.appendAudit(
    {
      actorId,
      action: 'BOOKING_CREATED',
      entityType: 'Booking',
      entityId: booking.id,
      after: {
        personId: booking.personId,
        assignmentId: booking.assignmentId,
        timeTypeId: booking.timeTypeId,
        startTime: booking.startTime.toISOString(),
        endTime: booking.endTime?.toISOString() ?? null,
        source: booking.source,
        workflowId: request?.workflowId,
      },
      reason: request?.reason,
    },
    tx,
  );

  await eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'booking.created',
      aggregateType: 'Booking',
      aggregateId: booking.id,
      payload: {
        personId: booking.personId,
        assignmentId: booking.assignmentId,
        timeTypeCode: booking.timeType.code,
        source: booking.source,
      },
    },
    tx,
  );

  return booking;
}
