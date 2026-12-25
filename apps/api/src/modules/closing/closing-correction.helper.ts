/** Creates controlled, auditable corrections against closing-period records. */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AbsenceStatus,
  BookingSource,
  ClosingStatus,
  WorkflowStatus,
  WorkflowType,
  type TimeTypeCategory,
} from '@cueq/database';
import {
  applyCutoffLock,
  isWorkingTimeCategory,
  roundToTwo,
  WORKING_TIME_CATEGORIES,
} from '@cueq/domain';
import { ClosingAbsenceCorrectionSchema, ClosingBookingCorrectionSchema } from '@cueq/contracts';
import { assertProjectAllocationsFit } from '../projects/public.js';
import {
  ABSENCE_CORRECTION_PORT,
  type AbsenceCorrectionPort,
  type ChangedAbsenceDays,
} from '../../application/ports/absence-correction.port.js';
import { boundaryInstant, periodCoordinate } from '../../application/time/month-boundaries.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import {
  WORKFLOW_RUNTIME_PORT,
  type WorkflowRuntimePort,
} from '../../application/ports/workflow-runtime.port.js';
import type { Prisma } from '@cueq/database';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import {
  ClosingLockHelper,
  toCoreClosingStatus,
} from '../../platform/transactions/closing-lock.helper.js';
import { HR_LIKE_ROLES, PersonHelper, AssignmentHelper } from '../people/public.js';
import {
  actualHoursForInterval,
  inclusivePeriodEndToExclusive,
  requireActiveTimeType,
  targetHoursForInterval,
} from '../attendance/public.js';
import { toClosingActorRole } from './closing-mapping.js';
import { assertCurrentCorrectionRound, withdrawLeadSignature } from './closing-correction-round.js';
import { correctCallOut } from '../../application/roster/deployment-booking-sync.js';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import {
  lockClosingPeriodWrites,
  lockPersonWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';

type BookingCorrection = ReturnType<typeof ClosingBookingCorrectionSchema.parse>;
type NewBookingCorrection = BookingCorrection & { timeTypeId: string };

function requireInterval(input: { startTime?: string; endTime?: string }) {
  const startTime = new Date(input.startTime ?? '');
  const endTime = new Date(input.endTime ?? '');
  if (
    Number.isNaN(startTime.getTime()) ||
    Number.isNaN(endTime.getTime()) ||
    startTime >= endTime
  ) {
    throw new BadRequestException('startTime and endTime must form a valid interval.');
  }
  assertNotAfterTomorrow(startTime, endTime);
  return { startTime, endTime };
}

/** HR corrects and approves other people's records, never their own. */
const ownRecord = (message: string) =>
  new ForbiddenException({ code: 'CLOSING_CORRECTION_OWN_RECORD', message });

/**
 * Creates controlled corrections for closed-period data without reopening the original operational record.
 * Each correction is lock-checked and audit-linked to preserve payroll traceability.
 */
@Injectable()
export class ClosingCorrectionHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(WORKFLOW_RUNTIME_PORT)
    private readonly workflowRuntimeService: WorkflowRuntimePort,
    @Inject(EventOutboxHelper) private readonly eventOutboxHelper: EventOutboxHelper,
    @Inject(ABSENCE_CORRECTION_PORT) private readonly absences: AbsenceCorrectionPort,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}

  async postCloseCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    reason?: string,
  ): Promise<unknown> {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can create post-close corrections.');
    }

    const actor = await this.personHelper.personForUser(user);
    return this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);

      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) {
        throw new NotFoundException('Closing period not found.');
      }

      const transition = applyCutoffLock({
        currentStatus: toCoreClosingStatus(period.status),
        action: 'POST_CLOSE_CORRECTION',
        actorRole: toClosingActorRole(actor.role),
        checklistHasErrors: false,
      });

      if (transition.violations.length > 0) {
        throw new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          message: transition.violations.map((violation) => violation.message).join('; '),
          details: transition.violations,
        });
      }

      const assignment = await this.workflowRuntimeService.buildWorkflowAssignment(
        {
          type: WorkflowType.POST_CLOSE_CORRECTION,
          requesterId: actor.id,
          requesterOrganizationUnitId: actor.organizationUnitId,
        },
        tx,
      );

      const workflow = await tx.workflowInstance.create({
        data: {
          type: WorkflowType.POST_CLOSE_CORRECTION,
          status: assignment.status,
          requesterId: actor.id,
          approverId: assignment.approverId,
          entityType: 'ClosingPeriod',
          entityId: period.id,
          reason,
          requestPayload: {
            closingPeriodId,
          },
          submittedAt: assignment.submittedAt,
          dueAt: assignment.dueAt,
          escalationLevel: assignment.escalationLevel,
          delegationTrail: assignment.delegationTrail,
        },
      });

      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'POST_CLOSE_CORRECTION_CREATED',
          entityType: 'WorkflowInstance',
          entityId: workflow.id,
          after: {
            approverId: workflow.approverId,
            dueAt: workflow.dueAt?.toISOString() ?? null,
          },
          reason,
        },
        tx,
      );
      await this.notifications.append(tx, requestWaiting(workflow));

      return workflow;
    });
  }

  async applyPostCloseBookingCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload: unknown,
  ) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can apply post-close booking corrections.');
    }

    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(ClosingBookingCorrectionSchema, payload);
    const { bookingId, timeTypeId } = parsed;
    if (parsed.personId === actor.id) {
      throw ownRecord('Another HR user has to correct your own bookings.');
    }
    if (bookingId) {
      return this.prisma.$transaction((tx) =>
        this.correctExistingBooking(tx, actor.id, closingPeriodId, bookingId, parsed),
      );
    }
    // The contract requires a time type and an interval for a new booking.
    if (!timeTypeId) throw new BadRequestException('timeTypeId is required for a new booking.');
    const { startTime, endTime } = requireInterval(parsed);
    return this.prisma.$transaction((tx) =>
      this.applyPostCloseBookingCorrectionInTransaction(
        tx,
        actor.id,
        closingPeriodId,
        { ...parsed, timeTypeId },
        startTime,
        endTime,
      ),
    );
  }

  private async applyPostCloseBookingCorrectionInTransaction(
    tx: Prisma.TransactionClient,
    actorId: string,
    closingPeriodId: string,
    parsed: NewBookingCorrection,
    startTime: Date,
    endTime: Date,
  ) {
    await lockClosingPeriodWrites(tx, closingPeriodId);
    await lockPersonWrites(tx, [parsed.personId]);
    const { period, workflow, timeType, employment } = await this.validateCorrectionRequest(
      tx,
      closingPeriodId,
      parsed,
      startTime,
      endTime,
    );
    this.assertNotOwnApproval(workflow, parsed.personId);
    await this.assertNoCorrectionOverlap(tx, parsed.personId, startTime, endTime);
    const booking = await tx.booking.create({
      data: {
        personId: parsed.personId,
        assignmentId: employment.assignment.id,
        timeTypeId: parsed.timeTypeId,
        startTime,
        endTime,
        source: BookingSource.CORRECTION,
        note: parsed.note ?? parsed.reason,
      },
    });
    const durationHours = Number(
      ((endTime.getTime() - startTime.getTime()) / 3_600_000).toFixed(4),
    );
    await this.recalculateForBooking(
      tx,
      parsed.personId,
      employment.assignment.id,
      startTime,
      endTime,
      timeType.category,
    );
    const signature = await withdrawLeadSignature(tx, period);
    await this.appendCorrectionAudit(
      tx,
      actorId,
      closingPeriodId,
      workflow.id,
      booking,
      timeType.code,
      durationHours,
      parsed.reason,
      signature,
    );
    await this.eventOutboxHelper.enqueueDomainEvent(
      {
        eventType: 'booking.created',
        aggregateType: 'Booking',
        aggregateId: booking.id,
        payload: {
          personId: booking.personId,
          assignmentId: booking.assignmentId,
          timeTypeCode: timeType.code,
          source: booking.source,
        },
      },
      tx,
    );
    return {
      id: booking.id,
      closingPeriodId,
      workflowId: workflow.id,
      personId: booking.personId,
      assignmentId: booking.assignmentId,
      timeTypeId: booking.timeTypeId,
      timeTypeCode: timeType.code,
      timeTypeCategory: timeType.category,
      startTime: booking.startTime.toISOString(),
      endTime: booking.endTime?.toISOString() ?? endTime.toISOString(),
      source: booking.source,
      note: booking.note,
      durationHours,
    };
  }

  private async validateCorrectionRequest(
    tx: Prisma.TransactionClient,
    closingPeriodId: string,
    parsed: NewBookingCorrection,
    startTime: Date,
    endTime: Date,
  ) {
    const period = await this.findCorrectablePeriod(tx, closingPeriodId);
    this.assertInsidePeriod(period, startTime, endTime);
    const [workflow, employment, timeType] = await Promise.all([
      tx.workflowInstance.findUnique({ where: { id: parsed.workflowId } }),
      this.assignmentHelper.resolveInterval(
        parsed.personId,
        startTime,
        endTime,
        (parsed as { assignmentId?: string }).assignmentId,
        tx,
        { termsAtStart: true },
      ),
      requireActiveTimeType(tx, parsed.timeTypeId),
    ]);
    this.assertApprovedCorrectionWorkflow(workflow, period);
    if (period.organizationUnitId && employment.organizationUnitId !== period.organizationUnitId) {
      throw new BadRequestException(
        'Correction booking person must belong to the closing period organization unit.',
      );
    }
    return { period, workflow, timeType, employment };
  }

  private async correctExistingBooking(
    tx: Prisma.TransactionClient,
    actorId: string,
    closingPeriodId: string,
    bookingId: string,
    parsed: ReturnType<typeof ClosingBookingCorrectionSchema.parse>,
  ) {
    await lockClosingPeriodWrites(tx, closingPeriodId);
    await lockPersonWrites(tx, [parsed.personId]);
    const period = await this.findCorrectablePeriod(tx, closingPeriodId);
    const workflow = await tx.workflowInstance.findUnique({ where: { id: parsed.workflowId } });
    this.assertApprovedCorrectionWorkflow(workflow, period);
    this.assertNotOwnApproval(workflow, parsed.personId);
    const booking = await tx.booking.findUnique({
      where: { id: bookingId },
      include: { timeType: { select: { code: true, category: true } } },
    });
    if (
      !booking ||
      booking.personId !== parsed.personId ||
      (parsed.assignmentId && booking.assignmentId !== parsed.assignmentId)
    ) {
      throw new NotFoundException('This person has no such booking.');
    }
    const { assignmentId } = booking;
    // Both the old and the new interval have to lie in the month and unit that are open.
    const assertCorrectable = async (from: Date, to: Date | null) => {
      this.assertInsidePeriod(period, from, to ?? from);
      const employment = await this.assignmentHelper.resolveInterval(
        parsed.personId,
        from,
        to ?? undefined,
        assignmentId,
        tx,
        // As for every booking, a night over a change of terms belongs to the terms at its start.
        { termsAtStart: true },
      );
      if (
        period.organizationUnitId &&
        employment.organizationUnitId !== period.organizationUnitId
      ) {
        throw new BadRequestException(
          'Correction booking person must belong to the closing period organization unit.',
        );
      }
    };
    await assertCorrectable(booking.startTime, booking.endTime);
    const recalculate = async (from: Date, to: Date | null, category: TimeTypeCategory) => {
      // A booking without an end never counted.
      if (to) {
        await this.recalculateForBooking(tx, parsed.personId, assignmentId, from, to, category);
      }
    };
    const facts = (row: { timeTypeId: string; startTime: Date; endTime: Date | null }) => ({
      timeTypeId: row.timeTypeId,
      startTime: row.startTime.toISOString(),
      endTime: row.endTime?.toISOString() ?? null,
    });

    let result = booking;
    if (parsed.cancel) {
      await this.cancelBooking(tx, bookingId);
    } else {
      const { startTime, endTime } = requireInterval(parsed);
      await assertCorrectable(startTime, endTime);
      result = await this.changeBooking(tx, booking, parsed, startTime, endTime);
      await recalculate(startTime, endTime, result.timeType.category);
    }
    await recalculate(booking.startTime, booking.endTime, booking.timeType.category);
    const callOut = await correctCallOut(
      tx,
      parsed.personId,
      { ...booking, category: booking.timeType.category },
      parsed.cancel ? null : { ...result, category: result.timeType.category },
    );
    const signature = await withdrawLeadSignature(tx, period);

    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'POST_CLOSE_CORRECTION_APPLIED',
        entityType: 'Booking',
        entityId: bookingId,
        before: facts(booking),
        after: {
          closingPeriodId,
          workflowId: workflow.id,
          personId: parsed.personId,
          assignmentId,
          ...signature,
          ...callOut,
          ...(parsed.cancel ? { cancelled: true } : facts(result)),
        },
        reason: parsed.reason,
      },
      tx,
    );
    await this.eventOutboxHelper.enqueueDomainEvent(
      {
        eventType: 'booking.updated',
        aggregateType: 'Booking',
        aggregateId: bookingId,
        payload: {
          personId: parsed.personId,
          assignmentId,
          timeTypeCode: result.timeType.code,
          source: result.source,
          workflowId: workflow.id,
          ...(parsed.cancel ? { cancelled: true } : {}),
        },
      },
      tx,
    );
    return {
      id: bookingId,
      closingPeriodId,
      workflowId: workflow.id,
      personId: parsed.personId,
      assignmentId,
      timeTypeId: result.timeTypeId,
      timeTypeCode: result.timeType.code,
      timeTypeCategory: result.timeType.category,
      startTime: result.startTime.toISOString(),
      endTime: result.endTime?.toISOString() ?? null,
      source: result.source,
      note: result.note,
      durationHours: result.endTime
        ? Number(((result.endTime.getTime() - result.startTime.getTime()) / 3_600_000).toFixed(4))
        : 0,
      ...(parsed.cancel ? { cancelled: true } : {}),
    };
  }

  private async cancelBooking(tx: Prisma.TransactionClient, bookingId: string): Promise<void> {
    const allocated = await tx.projectTimeAllocation.aggregate({
      where: { bookingId },
      _sum: { minutes: true },
    });
    if (allocated._sum.minutes) {
      throw new ConflictException({
        code: 'CLOSING_CORRECTION_BOOKING_ALLOCATED',
        message:
          'Hours of this booking are allocated to a project. Release the allocation, then cancel the booking.',
      });
    }
    // Released allocations stay as empty rows that still point at the booking.
    await tx.projectTimeAllocation.deleteMany({ where: { bookingId } });
    await tx.booking.delete({ where: { id: bookingId } });
  }

  private async changeBooking<
    T extends {
      id: string;
      personId: string;
      timeTypeId: string;
      timeType: { code: string; category: TimeTypeCategory };
    },
  >(
    tx: Prisma.TransactionClient,
    booking: T,
    parsed: BookingCorrection,
    startTime: Date,
    endTime: Date,
  ) {
    const timeTypeId = parsed.timeTypeId ?? booking.timeTypeId;
    const overlap = await tx.booking.findFirst({
      where: {
        AND: [
          bookingOverlapWhere({ personId: booking.personId, startTime, endTime }),
          { id: { not: booking.id } },
        ],
      },
      select: { id: true },
    });
    if (overlap) {
      throw new BadRequestException('Correction booking overlaps with an existing booking.');
    }
    const timeType =
      timeTypeId === booking.timeTypeId
        ? booking.timeType
        : await requireActiveTimeType(tx, timeTypeId);
    await assertProjectAllocationsFit(tx, booking.id, startTime, endTime, timeTypeId);
    const updated = await tx.booking.update({
      where: { id: booking.id },
      data: { startTime, endTime, timeTypeId, note: parsed.note ?? parsed.reason },
    });
    return { ...booking, ...updated, timeType };
  }

  private assertInsidePeriod(
    period: { periodStart: Date; periodEnd: Date },
    from: Date,
    to: Date,
  ): void {
    if (
      from < boundaryInstant(period.periodStart) ||
      to > boundaryInstant(inclusivePeriodEndToExclusive(period.periodEnd))
    ) {
      throw new BadRequestException(
        'Correction booking interval must be inside the closing period time range.',
      );
    }
  }

  private async findCorrectablePeriod(tx: Prisma.TransactionClient, closingPeriodId: string) {
    const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
    if (!period) throw new NotFoundException('Closing period not found.');
    // An exported month is opened by the approval of a correction request, never written directly.
    if (period.status !== ClosingStatus.REVIEW) {
      throw new BadRequestException(
        'Post-close corrections require a period in REVIEW. Request a correction and have it approved.',
      );
    }
    return period;
  }

  private assertApprovedCorrectionWorkflow<
    T extends {
      type: WorkflowType;
      status: WorkflowStatus;
      entityType: string;
      entityId: string;
      createdAt: Date;
    },
  >(workflow: T | null, period: { id: string; closedAt: Date | null }): asserts workflow is T {
    if (!workflow) throw new NotFoundException('Post-close correction workflow not found.');
    if (
      workflow.type !== WorkflowType.POST_CLOSE_CORRECTION ||
      workflow.status !== WorkflowStatus.APPROVED ||
      workflow.entityType !== 'ClosingPeriod' ||
      workflow.entityId !== period.id
    ) {
      throw new BadRequestException(
        'workflowId must reference an APPROVED POST_CLOSE_CORRECTION workflow for this period.',
      );
    }
    assertCurrentCorrectionRound(workflow, period);
  }

  private assertNotOwnApproval(workflow: { approverId: string | null }, personId: string): void {
    if (workflow.approverId === personId) {
      throw ownRecord('Nobody approves a correction of their own bookings.');
    }
  }

  private async assertNoCorrectionOverlap(
    tx: Prisma.TransactionClient,
    personId: string,
    startTime: Date,
    endTime: Date,
  ) {
    const overlap = await tx.booking.findFirst({
      where: bookingOverlapWhere({ personId, startTime, endTime }),
      select: { id: true },
    });
    if (overlap)
      throw new BadRequestException('Correction booking overlaps with an existing booking.');
  }

  /** A sick day owes what was worked on it, so a booking can move target as well as hours. */
  private async recalculateForBooking(
    tx: Prisma.TransactionClient,
    personId: string,
    assignmentId: string,
    from: Date,
    to: Date,
    category: TimeTypeCategory,
  ) {
    if (!isWorkingTimeCategory(category)) return;
    const day = (instant: Date) => new Date(periodCoordinate(instant).toISOString().slice(0, 10));
    await this.recalculateAccounts(tx, {
      personId,
      assignmentId,
      from: day(from),
      to: day(new Date(to.getTime() - 1)),
    });
  }

  private async accountActualHours(
    tx: Prisma.TransactionClient,
    personId: string,
    assignmentId: string,
    from: Date,
    toExclusive: Date,
  ) {
    const start = boundaryInstant(from);
    const end = boundaryInstant(toExclusive);
    const bookings = await tx.booking.findMany({
      where: {
        personId,
        assignmentId,
        endTime: { not: null, gt: start },
        startTime: { lt: end },
        timeType: { category: { in: [...WORKING_TIME_CATEGORIES] } },
      },
      select: { startTime: true, endTime: true },
    });
    return actualHoursForInterval(bookings, start, end);
  }

  async applyPostCloseAbsenceCorrection(
    user: AuthenticatedIdentity,
    closingPeriodId: string,
    payload: unknown,
  ) {
    if (!HR_LIKE_ROLES.has(user.role)) {
      throw new ForbiddenException('Only HR/Admin can apply post-close absence corrections.');
    }
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(ClosingAbsenceCorrectionSchema, payload);
    if (parsed.personId === actor.id) {
      throw ownRecord('Another HR user has to correct your own absences.');
    }

    return this.prisma.$transaction(async (tx) => {
      await lockClosingPeriodWrites(tx, closingPeriodId);
      const period = await this.findCorrectablePeriod(tx, closingPeriodId);
      const workflow = await tx.workflowInstance.findUnique({ where: { id: parsed.workflowId } });
      this.assertApprovedCorrectionWorkflow(workflow, period);
      if (workflow.approverId === parsed.personId) {
        throw ownRecord('Nobody approves a correction of their own absence.');
      }
      const changed = await this.absences.correct(tx, {
        actorId: actor.id,
        personId: parsed.personId,
        change: parsed.change,
        reason: parsed.reason,
        checkDays: (days) => this.assertDaysCorrectable(tx, period, days),
      });
      const accounts = await this.recalculateAccounts(tx, {
        ...changed,
        personId: changed.absence.personId,
      });
      const signature = await withdrawLeadSignature(tx, period);
      await this.auditHelper.appendAudit(
        {
          actorId: actor.id,
          action: 'POST_CLOSE_CORRECTION_APPLIED',
          entityType: 'Absence',
          entityId: changed.absence.id,
          after: {
            closingPeriodId,
            workflowId: workflow.id,
            personId: parsed.personId,
            assignmentId: changed.assignmentId,
            action: parsed.change.action,
            from: changed.from.toISOString().slice(0, 10),
            to: changed.to.toISOString().slice(0, 10),
            accounts,
            ...signature,
          },
          reason: parsed.reason,
        },
        tx,
      );
      return {
        closingPeriodId,
        workflowId: workflow.id,
        absenceId: changed.absence.id,
        assignmentId: changed.assignmentId,
        accounts,
      };
    });
  }

  /** The correction opens its own period only; changed days of other months must be unlocked. */
  private async assertDaysCorrectable(
    tx: Prisma.TransactionClient,
    period: { periodStart: Date; periodEnd: Date; organizationUnitId: string | null },
    days: ChangedAbsenceDays[],
  ) {
    const inside = days.filter(
      ({ from, to }) => from <= period.periodEnd && to >= period.periodStart,
    );
    if (!inside.length) {
      throw new BadRequestException('The correction must change days inside the closing period.');
    }
    if (
      period.organizationUnitId &&
      inside.some((range) => range.organizationUnitId !== period.organizationUnitId)
    ) {
      throw new BadRequestException(
        'Correction person must belong to the closing period organization unit.',
      );
    }
    const lastDayBefore = new Date(period.periodStart.getTime() - 86_400_000);
    const firstDayAfter = inclusivePeriodEndToExclusive(period.periodEnd);
    for (const { organizationUnitId, from, to } of days) {
      const outside = [
        { from, to: to < lastDayBefore ? to : lastDayBefore },
        { from: from > firstDayAfter ? from : firstDayAfter, to },
      ].filter((range) => range.from <= range.to);
      for (const range of outside) {
        await this.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
          { organizationUnitId, ...range },
          tx,
        );
      }
    }
  }

  /** Recalculates target and balance of the accounts whose days the correction changed. */
  private async recalculateAccounts(
    tx: Prisma.TransactionClient,
    changed: { personId: string; assignmentId: string; from: Date; to: Date },
  ) {
    const { personId, assignmentId, from, to } = changed;
    const accounts = await tx.timeAccount.findMany({
      where: {
        personId,
        assignmentId,
        periodStart: { lt: new Date(to.getTime() + 86_400_000) },
        periodEnd: { gte: from },
      },
      orderBy: { periodStart: 'asc' },
    });
    const results = [];
    for (const account of accounts) {
      // A month's last account ends at 23:59:59, one before a change of terms where the next begins.
      const end =
        account.periodEnd.getUTCSeconds() === 59
          ? inclusivePeriodEndToExclusive(account.periodEnd)
          : account.periodEnd;
      const [terms, absences, bookings] = await Promise.all([
        tx.employmentTerm.findMany({
          where: {
            assignmentId,
            AND: [
              { OR: [{ effectiveFrom: null }, { effectiveFrom: { lt: end } }] },
              { OR: [{ effectiveTo: null }, { effectiveTo: { gt: account.periodStart } }] },
            ],
          },
          include: { holidayCalendar: true },
        }),
        tx.absence.findMany({
          where: {
            assignmentId,
            status: AbsenceStatus.APPROVED,
            startDate: { lt: end },
            endDate: { gte: new Date(account.periodStart.getTime() - 86_400_000) },
          },
          select: { type: true, startDate: true, endDate: true },
        }),
        // A sick day owes what was worked on it.
        tx.booking.findMany({
          where: {
            assignmentId,
            endTime: { gt: boundaryInstant(account.periodStart) },
            startTime: { lt: boundaryInstant(end) },
            timeType: { category: { in: [...WORKING_TIME_CATEGORIES] } },
          },
          select: { startTime: true, endTime: true },
        }),
      ]);
      const targetHours = roundToTwo(
        terms.reduce((sum, term) => {
          const start = new Date(
            Math.max(account.periodStart.getTime(), term.effectiveFrom?.getTime() ?? -Infinity),
          );
          const until = new Date(Math.min(end.getTime(), term.effectiveTo?.getTime() ?? Infinity));
          return start < until
            ? sum + targetHoursForInterval(term, start, until, absences, bookings)
            : sum;
        }, 0),
      );
      const actualHours = await this.accountActualHours(
        tx,
        personId,
        assignmentId,
        account.periodStart,
        end,
      );
      const balance = roundToTwo(actualHours - targetHours);
      await tx.timeAccount.update({
        where: { id: account.id },
        data: { targetHours, actualHours, balance },
      });
      results.push({ id: account.id, targetHours, actualHours, balance });
    }
    return results;
  }

  private async appendCorrectionAudit(
    tx: Prisma.TransactionClient,
    actorId: string,
    closingPeriodId: string,
    workflowId: string,
    booking: {
      id: string;
      personId: string;
      assignmentId: string;
      timeTypeId: string;
      startTime: Date;
      endTime: Date | null;
    },
    timeTypeCode: string,
    durationHours: number,
    reason: string,
    signature: { leadSignatureCleared?: true },
  ) {
    await this.auditHelper.appendAudit(
      {
        actorId,
        action: 'POST_CLOSE_CORRECTION_APPLIED',
        entityType: 'Booking',
        entityId: booking.id,
        after: {
          closingPeriodId,
          workflowId,
          personId: booking.personId,
          assignmentId: booking.assignmentId,
          timeTypeId: booking.timeTypeId,
          timeTypeCode,
          startTime: booking.startTime.toISOString(),
          endTime: booking.endTime?.toISOString() ?? null,
          durationHours,
          ...signature,
        },
        reason,
      },
      tx,
    );
  }
}
