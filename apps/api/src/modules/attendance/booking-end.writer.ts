/** Ends the caller's running booking; the server clock decides the end. */
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { MAX_RUNNING_BOOKING_MS } from '../../persistence/queries/booking-overlap.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';

export async function writeBookingEnd(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    bookingId: string;
    personId: string;
    endTime: Date;
    resolved: ResolvedEmployment;
    assignmentHelper: Pick<AssignmentHelper, 'assertUnchanged'>;
    assertClosingUnlocked: (tx: Prisma.TransactionClient) => Promise<void>;
    auditHelper: Pick<AuditHelper, 'appendAudit'>;
    eventOutboxHelper: Pick<EventOutboxHelper, 'enqueueDomainEvent'>;
  },
) {
  const { actorId, bookingId, personId, endTime, resolved } = input;
  await input.assertClosingUnlocked(tx);
  await lockPersonWrites(tx, [personId]);
  const current = await tx.booking.findUnique({ where: { id: bookingId } });
  if (!current) throw new NotFoundException('Booking not found');
  if (current.endTime) {
    throw new ConflictException({
      code: 'BOOKING_ALREADY_ENDED',
      message: 'This booking already has an end time.',
    });
  }
  if (endTime <= current.startTime) {
    throw new ConflictException({
      code: 'BOOKING_NOT_STARTED',
      message: 'This booking starts in the future and cannot be ended yet.',
    });
  }
  if (endTime.getTime() - current.startTime.getTime() > MAX_RUNNING_BOOKING_MS) {
    throw new ConflictException({
      code: 'BOOKING_END_NEEDS_CORRECTION',
      message:
        'This booking started more than 16 hours ago. Request a correction with its real end.',
    });
  }
  await input.assignmentHelper.assertUnchanged(tx, resolved, current.startTime);

  const booking = await tx.booking.update({
    where: { id: bookingId },
    data: { endTime },
    include: { timeType: true },
  });
  await input.auditHelper.appendAudit(
    {
      actorId,
      action: 'BOOKING_ENDED',
      entityType: 'Booking',
      entityId: booking.id,
      before: { endTime: null },
      after: { personId, endTime: endTime.toISOString() },
    },
    tx,
  );
  await input.eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'booking.ended',
      aggregateType: 'Booking',
      aggregateId: booking.id,
      payload: {
        personId,
        assignmentId: booking.assignmentId,
        timeTypeCode: booking.timeType.code,
        source: booking.source,
      },
    },
    tx,
  );
  return booking;
}
