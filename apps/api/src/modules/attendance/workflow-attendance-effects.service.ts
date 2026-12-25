/** Owns booking and time-account mutations caused by approved workflows. */
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { BookingSource, WorkflowType } from '@cueq/database';
import {
  BookingCorrectionPayloadSchema,
  isBookingDurationAllowed,
  MissingBookingPayloadSchema,
  OvertimeApprovalPayloadSchema,
} from '@cueq/contracts';
import type {
  AttendanceWorkflowEffectsPort,
  WorkflowEffectInput,
  WorkflowPreApprovalInput,
} from '../../application/ports/workflow-side-effects.port.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import { assertProjectAllocationsFit } from '../projects/public.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { AssignmentHelper } from '../people/public.js';
import { assertNoAbsenceForbidsWork, writeBookingCreation } from './booking-create.writer.js';
import { requireActiveTimeType } from './active-time-type.js';
import { correctCallOut } from '../../application/roster/deployment-booking-sync.js';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { overtimeInstant } from './approved-overtime.js';

type BookingForCorrection = {
  assignmentId: string;
  startTime: Date;
  endTime: Date | null;
};

function assertCorrectionAssignment(
  workflowAssignmentId: string | null,
  requestAssignmentId: string | undefined,
  bookingAssignmentId: string,
) {
  if (!workflowAssignmentId || bookingAssignmentId !== workflowAssignmentId) {
    throw new BadRequestException('Booking correction appointment does not match its workflow.');
  }
  if (requestAssignmentId && requestAssignmentId !== workflowAssignmentId) {
    throw new BadRequestException('Booking correction appointment does not match its workflow.');
  }
}

function correctedBookingRange(
  correction: ReturnType<typeof BookingCorrectionPayloadSchema.parse>,
  booking: BookingForCorrection,
) {
  const startTime = correction.startTime ? new Date(correction.startTime) : booking.startTime;
  const endTime = correction.endTime ? new Date(correction.endTime) : booking.endTime;
  if (endTime && startTime >= endTime) {
    throw new BadRequestException('Corrected booking endTime must be after startTime.');
  }
  if (endTime && !isBookingDurationAllowed(startTime, endTime)) {
    throw new BadRequestException('Corrected booking duration must not exceed 7 days.');
  }
  assertNotAfterTomorrow(startTime, endTime);
  return { startTime, endTime };
}

@Injectable()
export class WorkflowAttendanceEffectsService implements AttendanceWorkflowEffectsPort {
  constructor(
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
  ) {}

  async validateWorkflowPreApproval({ decision, tx }: WorkflowPreApprovalInput) {
    if (decision.type !== WorkflowType.OVERTIME_APPROVAL || decision.entityType !== 'TimeAccount') {
      return;
    }
    const request = OvertimeApprovalPayloadSchema.parse(decision.requestPayload ?? {});
    if (
      !decision.assignmentId ||
      (request.assignmentId && request.assignmentId !== decision.assignmentId)
    ) {
      throw new BadRequestException('Overtime approval appointment does not match its workflow.');
    }
    const account = await tx.timeAccount.findFirst({
      where: {
        id: decision.entityId,
        personId: request.personId,
        assignmentId: decision.assignmentId,
        periodStart: { lte: new Date(request.periodStart) },
        periodEnd: { gte: new Date(request.periodEnd) },
      },
      select: { id: true },
      orderBy: { periodStart: 'desc' },
    });
    if (!account)
      throw new BadRequestException('No matching time account found for overtime approval.');
  }

  async applyWorkflowEffect({ actorId, action, decision, reason, tx }: WorkflowEffectInput) {
    if (
      decision.type === WorkflowType.BOOKING_CORRECTION &&
      decision.entityType === 'Booking' &&
      action === 'APPROVE'
    ) {
      await this.applyBookingCorrection(actorId, decision, reason, tx);
    }
    if (
      decision.type === WorkflowType.BOOKING_CORRECTION &&
      decision.entityType === 'EmploymentAssignment' &&
      action === 'APPROVE'
    ) {
      await this.applyMissingBooking(actorId, decision, reason, tx);
    }
    if (decision.type === WorkflowType.OVERTIME_APPROVAL && action === 'APPROVE') {
      await this.applyOvertimeApproval(actorId, decision, reason, tx);
    }
  }

  private async applyMissingBooking(
    actorId: string,
    decision: WorkflowEffectInput['decision'],
    reason: string | undefined,
    tx: WorkflowEffectInput['tx'],
  ) {
    const missing = MissingBookingPayloadSchema.parse(decision.requestPayload ?? {});
    if (missing.assignmentId !== decision.assignmentId) {
      throw new BadRequestException('Booking appointment does not match its workflow.');
    }
    const startTime = new Date(missing.startTime);
    const endTime = new Date(missing.endTime);
    const resolved = await this.assignmentHelper.resolveInterval(
      missing.personId,
      startTime,
      endTime,
      missing.assignmentId,
      tx,
      { termsAtStart: true },
    );
    await writeBookingCreation(tx, {
      actorId,
      parsed: { ...missing, source: BookingSource.MANUAL },
      resolved,
      startTime,
      endTime,
      from: startTime,
      assignmentHelper: this.assignmentHelper,
      // The decision has locked the month and checked it before this effect runs.
      assertClosingUnlocked: async () => undefined,
      auditHelper: this.auditHelper,
      eventOutboxHelper: this.eventOutboxHelper,
      request: { workflowId: decision.id, reason },
    });
  }

  private async applyBookingCorrection(
    actorId: string,
    decision: WorkflowEffectInput['decision'],
    reason: string | undefined,
    tx: WorkflowEffectInput['tx'],
  ) {
    const correction = BookingCorrectionPayloadSchema.parse(decision.requestPayload ?? {});
    if (correction.bookingId !== decision.entityId) {
      throw new BadRequestException(
        'Booking correction payload does not match its workflow target.',
      );
    }
    const booking = await tx.booking.findUnique({
      where: { id: decision.entityId },
      select: {
        id: true,
        personId: true,
        assignmentId: true,
        timeTypeId: true,
        startTime: true,
        endTime: true,
        timeType: { select: { category: true } },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found for approved correction.');
    assertCorrectionAssignment(
      decision.assignmentId,
      correction.assignmentId,
      booking.assignmentId,
    );
    const { startTime, endTime } = correctedBookingRange(correction, booking);
    const overlap = await tx.booking.findFirst({
      where: {
        AND: [
          bookingOverlapWhere({ personId: booking.personId, startTime, endTime }),
          { id: { not: booking.id } },
        ],
      },
      select: { id: true },
    });
    if (overlap)
      throw new BadRequestException('Corrected booking overlaps with an existing booking.');

    await assertNoAbsenceForbidsWork(tx, { ...booking, startTime, endTime }, booking);
    // A booking keeps a type that was switched off since; only a new choice must be active.
    if (correction.timeTypeId && correction.timeTypeId !== booking.timeTypeId) {
      await requireActiveTimeType(tx, correction.timeTypeId);
    }
    await assertProjectAllocationsFit(tx, booking.id, startTime, endTime, correction.timeTypeId);
    const updated = await tx.booking.update({
      where: { id: booking.id },
      data: { startTime, endTime, timeTypeId: correction.timeTypeId ?? booking.timeTypeId },
      include: { timeType: { select: { code: true, category: true } } },
    });
    const callOut = await correctCallOut(
      tx,
      booking.personId,
      { ...booking, category: booking.timeType.category },
      { ...updated, category: updated.timeType.category },
    );
    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'BOOKING_UPDATED',
        entityType: 'Booking',
        entityId: updated.id,
        before: {
          timeTypeId: booking.timeTypeId,
          startTime: booking.startTime.toISOString(),
          endTime: booking.endTime?.toISOString() ?? null,
        },
        after: {
          timeTypeId: updated.timeTypeId,
          assignmentId: booking.assignmentId,
          startTime: updated.startTime.toISOString(),
          endTime: updated.endTime?.toISOString() ?? null,
          workflowId: decision.id,
          ...callOut,
        },
        reason,
      },
      tx,
    );
    await this.eventOutboxHelper.enqueueDomainEvent(
      {
        eventType: 'booking.updated',
        aggregateType: 'Booking',
        aggregateId: updated.id,
        payload: {
          personId: updated.personId,
          assignmentId: updated.assignmentId,
          timeTypeCode: updated.timeType.code,
          source: updated.source,
          workflowId: decision.id,
        },
      },
      tx,
    );
  }

  private async applyOvertimeApproval(
    actorId: string,
    decision: WorkflowEffectInput['decision'],
    reason: string | undefined,
    tx: WorkflowEffectInput['tx'],
  ) {
    const request = OvertimeApprovalPayloadSchema.parse(decision.requestPayload ?? {});
    if (
      !decision.assignmentId ||
      (request.assignmentId && request.assignmentId !== decision.assignmentId)
    ) {
      throw new BadRequestException('Overtime approval appointment does not match its workflow.');
    }
    // Requests filed before this change name their account; the others only the appointment.
    const at = overtimeInstant(request.periodEnd);
    const account = await tx.timeAccount.findFirst({
      where: {
        personId: request.personId,
        assignmentId: decision.assignmentId,
        ...(decision.entityType === 'TimeAccount'
          ? { id: decision.entityId }
          : { periodStart: { lte: at }, periodEnd: { gt: at } }),
      },
      orderBy: { periodStart: 'desc' },
    });
    if (!account) {
      if (decision.entityType === 'TimeAccount') {
        throw new NotFoundException('No matching time account found for overtime approval.');
      }
      // The hours are added when HR prepares the account.
      await this.auditHelper.appendAudit(
        {
          actorId,
          action: 'OVERTIME_APPROVED',
          entityType: 'EmploymentAssignment',
          entityId: decision.assignmentId,
          after: { overtimeHours: request.overtimeHours, workflowId: decision.id },
          reason,
        },
        tx,
      );
      return;
    }

    const nextOvertimeHours =
      Number(Number(account.overtimeHours).toFixed(2)) + request.overtimeHours;
    const updated = await tx.timeAccount.update({
      where: { id: account.id },
      data: { overtimeHours: Number(nextOvertimeHours.toFixed(2)) },
    });
    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'OVERTIME_APPROVED',
        entityType: 'TimeAccount',
        entityId: updated.id,
        before: { overtimeHours: Number(account.overtimeHours) },
        after: { overtimeHours: Number(updated.overtimeHours), workflowId: decision.id },
        reason,
      },
      tx,
    );
  }
}
