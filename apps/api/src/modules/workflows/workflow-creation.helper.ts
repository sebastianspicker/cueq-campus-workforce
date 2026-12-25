/** Creates domain-specific workflow requests with transactional routing and audit evidence. */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { WorkflowStatus, WorkflowType } from '@cueq/database';
import {
  BookingCorrectionSchema,
  MissingBookingSchema,
  ShiftSwapRequestSchema,
  OvertimeApprovalRequestSchema,
} from '@cueq/contracts';
import type { BookingCorrectionPayload, MissingBookingPayload } from '@cueq/contracts';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import {
  AssignmentHelper,
  HR_LIKE_ROLES,
  PersonHelper,
  assertCanActForPerson,
} from '../people/public.js';
import { AuditHelper } from '../audit/public.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  requestWaiting,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { assertShiftSwappable } from '../scheduling/public.js';
import { assertNoAbsenceForbidsWork, requireActiveTimeType } from '../attendance/public.js';
import { appointmentInUnit, overtimePeriod } from './workflow-request-appointments.js';
import { WorkflowRuntimeService } from './workflow-runtime.service.js';
import {
  lockPersonWrites,
  lockPolicyReadsShared,
  lockRosterWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import {
  ClosingLockHelper,
  toCoreClosingStatus,
} from '../../platform/transactions/closing-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { WORKFLOW_ROUTING_LOCK_SCOPE } from './workflow-assignment.helper.js';
import type { WorkflowAssignmentResult } from './workflow-contracts.js';

/** Kept in the request, so that escalation leaves a change to a locked month with HR. */
const hrOnlyMark = (lockedPeriod: object | null) => (lockedPeriod ? { hrOnly: true as const } : {});

/** What approving would refuse is refused when the request is made, before anyone waits for it. */
async function assertApprovable(
  tx: Prisma.TransactionClient,
  booking: Parameters<typeof assertNoAbsenceForbidsWork>[1],
  timeTypeId: string | undefined,
  stored?: { startTime: Date; endTime: Date | null; timeTypeId: string },
) {
  await assertNoAbsenceForbidsWork(tx, booking, stored);
  // A booking may keep a type that was switched off since.
  if (timeTypeId && timeTypeId !== stored?.timeTypeId) await requireActiveTimeType(tx, timeTypeId);
}

/** A calendar month in local time, with room for the change to winter time. */
const MAX_OVERTIME_PERIOD_MS = 32 * 86_400_000;

/**
 * One period is paid once: a request may not overlap an open one, and may add to approved hours
 * only as a supplement that HR confirms.
 */
async function assertNotYetRequested(
  tx: Prisma.TransactionClient,
  input: { assignmentId: string; start: Date; end: Date; supplement: boolean },
) {
  const earlier = await tx.workflowInstance.findMany({
    where: {
      type: WorkflowType.OVERTIME_APPROVAL,
      assignmentId: input.assignmentId,
      status: {
        in: [
          WorkflowStatus.DRAFT,
          WorkflowStatus.SUBMITTED,
          WorkflowStatus.PENDING,
          WorkflowStatus.ESCALATED,
          WorkflowStatus.APPROVED,
        ],
      },
    },
    select: { id: true, status: true, requestPayload: true },
  });
  const overlapping = earlier.filter(({ requestPayload }) => {
    const period = (requestPayload ?? {}) as { periodStart?: string; periodEnd?: string };
    return (
      Date.parse(period.periodStart ?? '') < input.end.getTime() &&
      Date.parse(period.periodEnd ?? '') > input.start.getTime()
    );
  });
  const open = overlapping.find((workflow) => workflow.status !== WorkflowStatus.APPROVED);
  if (open) {
    throw new ConflictException({
      code: 'OVERTIME_APPROVAL_ALREADY_OPEN',
      message: 'An overtime request for this period is already open.',
      workflowId: open.id,
    });
  }
  const [approved] = overlapping;
  if (approved && !input.supplement) {
    throw new ConflictException({
      code: 'OVERTIME_ALREADY_APPROVED',
      message:
        'Overtime for this period is already approved. Ask HR to file further hours as a supplement.',
      workflowId: approved.id,
    });
  }
}

/**
 * Creates domain-specific workflow requests with routing, entity locks, and creation audit evidence in one transaction.
 */
@Injectable()
export class WorkflowCreationHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
    @Inject(AssignmentHelper) private readonly assignmentHelper: AssignmentHelper,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(WorkflowRuntimeService)
    private readonly workflowRuntimeService: WorkflowRuntimeService,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
    @Inject(ClosingLockHelper) private readonly closingLockHelper: ClosingLockHelper,
  ) {}

  /** The first locked closing period that one of these ranges of a unit falls into. */
  private async lockedPeriod(
    tx: Prisma.TransactionClient,
    organizationUnitId: string,
    ranges: Array<{ from: Date; to: Date }>,
  ) {
    const inputs = ranges.map((range) => ({ organizationUnitId, ...range }));
    const locked = await this.closingLockHelper.lockedClosingPeriodsForRangesInTransaction(
      inputs,
      tx,
    );
    const [period] = locked.values();
    return period
      ? {
          periodStart: period.periodStart.toISOString(),
          periodEnd: period.periodEnd.toISOString(),
          status: toCoreClosingStatus(period.status),
        }
      : null;
  }

  private async createWorkflowAndAppendCreationAudit(
    tx: Prisma.TransactionClient,
    input: {
      type: WorkflowType;
      requesterId: string;
      subjectPersonId: string;
      assignmentId: string;
      entityType: string;
      entityId: string;
      reason: string;
      requestPayload: Prisma.InputJsonValue;
      assignment: WorkflowAssignmentResult;
      auditAfter: Prisma.JsonObject;
    },
  ) {
    const created = await tx.workflowInstance.create({
      data: {
        type: input.type,
        status: input.assignment.status,
        requesterId: input.requesterId,
        subjectPersonId: input.subjectPersonId,
        assignmentId: input.assignmentId,
        approverId: input.assignment.approverId,
        entityType: input.entityType,
        entityId: input.entityId,
        reason: input.reason,
        requestPayload: input.requestPayload,
        submittedAt: input.assignment.submittedAt,
        dueAt: input.assignment.dueAt,
        escalationLevel: input.assignment.escalationLevel,
        delegationTrail: input.assignment.delegationTrail,
      },
    });

    await this.auditHelper.appendAudit(
      {
        actorId: input.requesterId,
        action: 'WORKFLOW_CREATED',
        entityType: 'WorkflowInstance',
        entityId: created.id,
        after: {
          type: created.type,
          status: created.status,
          approverId: created.approverId,
          dueAt: created.dueAt?.toISOString() ?? null,
          ...input.auditAfter,
        },
        reason: input.reason,
      },
      tx,
    );
    await this.notifications.append(tx, requestWaiting(created));

    return created;
  }

  async createBookingCorrection(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    const requester = await this.personHelper.personForUser(user);
    const parsed = parseRequest(BookingCorrectionSchema, payload);
    assertNotAfterTomorrow(
      parsed.startTime ? new Date(parsed.startTime) : null,
      parsed.endTime ? new Date(parsed.endTime) : null,
    );

    const { workflow, assignment, lockedPeriod } = await this.prisma.$transaction(async (tx) => {
      await lockPolicyReadsShared(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
      const routingBooking = await tx.booking.findUnique({
        where: { id: parsed.bookingId },
        select: { personId: true, assignmentId: true, startTime: true, endTime: true },
      });
      if (!routingBooking) {
        throw new NotFoundException('Booking not found.');
      }

      assertCanActForPerson(user, requester.id, routingBooking.personId);
      if (parsed.assignmentId && parsed.assignmentId !== routingBooking.assignmentId) {
        throw new BadRequestException('Booking correction appointment does not match booking.');
      }
      await lockPersonWrites(tx, [routingBooking.personId]);
      const booking = await tx.booking.findUnique({
        where: { id: parsed.bookingId },
      });
      if (!booking) {
        throw new NotFoundException('Booking not found.');
      }
      if (booking.personId !== routingBooking.personId) {
        throw new ConflictException({
          code: 'BOOKING_OWNER_CHANGED',
          message: 'Booking ownership changed; retry the correction request.',
          retryable: true,
        });
      }
      if (booking.assignmentId !== routingBooking.assignmentId) {
        throw new ConflictException({
          code: 'BOOKING_ASSIGNMENT_CHANGED',
          message: 'Booking appointment changed; retry the correction request.',
          retryable: true,
        });
      }

      const startTime = parsed.startTime ? new Date(parsed.startTime) : booking.startTime;
      const endTime = parsed.endTime ? new Date(parsed.endTime) : booking.endTime;
      const resolved = await this.assignmentHelper.resolveInterval(
        booking.personId,
        startTime,
        endTime ?? undefined,
        booking.assignmentId,
        tx,
        { termsAtStart: true },
      );

      await assertApprovable(tx, { ...booking, startTime, endTime }, parsed.timeTypeId, booking);

      // Nobody can approve a change to a locked month; HR can reopen or correct it instead.
      const lockedPeriod = await this.lockedPeriod(tx, resolved.organizationUnitId, [
        { from: booking.startTime, to: booking.endTime ?? booking.startTime },
        { from: startTime, to: endTime ?? startTime },
      ]);
      const assignment = await this.workflowRuntimeService.buildWorkflowAssignment(
        {
          hrOnly: lockedPeriod !== null,
          type: WorkflowType.BOOKING_CORRECTION,
          requesterId: requester.id,
          subjectPersonIds: [booking.personId],
          requesterOrganizationUnitId: resolved.organizationUnitId,
          preferredApproverId: resolved.supervisorId ?? undefined,
        },
        tx,
      );
      const created = await this.createWorkflowAndAppendCreationAudit(tx, {
        type: WorkflowType.BOOKING_CORRECTION,
        requesterId: requester.id,
        subjectPersonId: booking.personId,
        assignmentId: booking.assignmentId,
        entityType: 'Booking',
        entityId: booking.id,
        reason: parsed.reason,
        requestPayload: {
          bookingId: parsed.bookingId,
          assignmentId: booking.assignmentId,
          startTime: parsed.startTime,
          endTime: parsed.endTime,
          timeTypeId: parsed.timeTypeId,
          previous: {
            startTime: booking.startTime.toISOString(),
            endTime: booking.endTime?.toISOString() ?? null,
            timeTypeId: booking.timeTypeId,
          },
          ...hrOnlyMark(lockedPeriod),
        } satisfies BookingCorrectionPayload & { hrOnly?: true },
        assignment,
        auditAfter: {
          traversedApprovers: assignment.traversedApprovers,
        },
      });

      return { workflow: created, assignment, lockedPeriod };
    });

    return {
      ...workflow,
      escalated: assignment.escalated,
      traversedApprovers: assignment.traversedApprovers,
      lockedPeriod,
    };
  }

  /** Work of the past enters the time account only after somebody else has agreed. */
  async createMissingBooking(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    const requester = await this.personHelper.personForUser(user);
    const parsed = parseRequest(MissingBookingSchema, payload);
    const personId = parsed.personId ?? requester.id;
    assertCanActForPerson(user, requester.id, personId);
    const startTime = new Date(parsed.startTime);
    const endTime = new Date(parsed.endTime);
    if (endTime > new Date()) {
      throw new BadRequestException('A missing booking has to lie in the past.');
    }

    const { workflow, assignment, lockedPeriod } = await this.prisma.$transaction(async (tx) => {
      await lockPolicyReadsShared(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
      await lockPersonWrites(tx, [personId]);
      const resolved = await this.assignmentHelper.resolveInterval(
        personId,
        startTime,
        endTime,
        parsed.assignmentId,
        tx,
        { termsAtStart: true },
      );
      const overlap = await tx.booking.findFirst({
        where: bookingOverlapWhere({ personId, startTime, endTime }),
        select: { id: true },
      });
      if (overlap) {
        throw new ConflictException({
          code: 'MISSING_BOOKING_OVERLAP',
          message: 'There is already a booking at this time. Ask for a correction of it instead.',
          bookingId: overlap.id,
        });
      }
      await assertApprovable(
        tx,
        { personId, assignmentId: resolved.assignment.id, startTime, endTime },
        parsed.timeTypeId,
      );

      const lockedPeriod = await this.lockedPeriod(tx, resolved.organizationUnitId, [
        { from: startTime, to: endTime },
      ]);
      const assignment = await this.workflowRuntimeService.buildWorkflowAssignment(
        {
          hrOnly: lockedPeriod !== null,
          type: WorkflowType.BOOKING_CORRECTION,
          requesterId: requester.id,
          subjectPersonIds: [personId],
          requesterOrganizationUnitId: resolved.organizationUnitId,
          preferredApproverId: resolved.supervisorId ?? undefined,
        },
        tx,
      );
      const assignmentId = resolved.assignment.id;
      const created = await this.createWorkflowAndAppendCreationAudit(tx, {
        type: WorkflowType.BOOKING_CORRECTION,
        requesterId: requester.id,
        subjectPersonId: personId,
        assignmentId,
        entityType: 'EmploymentAssignment',
        entityId: assignmentId,
        reason: parsed.reason,
        requestPayload: {
          personId,
          assignmentId,
          timeTypeId: parsed.timeTypeId,
          startTime: parsed.startTime,
          endTime: parsed.endTime,
          ...hrOnlyMark(lockedPeriod),
        } satisfies MissingBookingPayload & { hrOnly?: true },
        assignment,
        auditAfter: { traversedApprovers: assignment.traversedApprovers },
      });
      return { workflow: created, assignment, lockedPeriod };
    });

    return {
      ...workflow,
      escalated: assignment.escalated,
      traversedApprovers: assignment.traversedApprovers,
      lockedPeriod,
    };
  }

  async createShiftSwapWorkflow(user: AuthenticatedIdentity, payload: unknown): Promise<unknown> {
    const requester = await this.personHelper.personForUser(user);
    const parsed = parseRequest(ShiftSwapRequestSchema, payload);
    assertCanActForPerson(user, requester.id, parsed.fromPersonId);

    const workflow = await this.prisma.$transaction(async (tx) => {
      await lockPolicyReadsShared(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
      const routingShift = await tx.shift.findUnique({
        where: { id: parsed.shiftId },
        select: { rosterId: true },
      });
      if (!routingShift) {
        throw new NotFoundException('Shift not found.');
      }

      await lockRosterWrites(tx, [routingShift.rosterId]);
      await lockPersonWrites(tx, [parsed.fromPersonId, parsed.toPersonId]);
      const shift = await tx.shift.findUnique({
        where: { id: parsed.shiftId },
        include: {
          assignments: true,
          roster: { select: { organizationUnitId: true } },
        },
      });
      if (!shift) {
        throw new NotFoundException('Shift not found.');
      }
      if (shift.rosterId !== routingShift.rosterId) {
        throw new ConflictException({
          code: 'SHIFT_ROSTER_CHANGED',
          message: 'Shift roster changed; retry the swap request.',
          retryable: true,
        });
      }
      const sourceShiftAssignment = shift.assignments.find(
        (item) => item.personId === parsed.fromPersonId,
      );
      if (!sourceShiftAssignment) {
        throw new BadRequestException('fromPersonId is not assigned to the shift.');
      }
      if (parsed.assignmentId && parsed.assignmentId !== sourceShiftAssignment.assignmentId) {
        throw new BadRequestException('Source appointment does not match the shift assignment.');
      }
      await assertShiftSwappable(tx, shift, parsed.fromPersonId);
      const sourceEmployment = await this.assignmentHelper.resolveInterval(
        parsed.fromPersonId,
        shift.startTime,
        shift.endTime,
        sourceShiftAssignment.assignmentId,
        tx,
        { termsAtStart: true },
      );
      const toAssignmentId =
        parsed.toAssignmentId ??
        (await appointmentInUnit(this.assignmentHelper, tx, {
          personId: parsed.toPersonId,
          organizationUnitId: shift.roster.organizationUnitId,
          from: shift.startTime,
          to: shift.endTime,
        }));
      const targetEmployment = await this.assignmentHelper.resolveInterval(
        parsed.toPersonId,
        shift.startTime,
        shift.endTime,
        toAssignmentId,
        tx,
        { termsAtStart: true },
      );
      if (
        sourceEmployment.organizationUnitId !== shift.roster.organizationUnitId ||
        targetEmployment.organizationUnitId !== shift.roster.organizationUnitId
      ) {
        throw new BadRequestException(
          'Shift-swap appointments must belong to the shift roster organization unit.',
        );
      }
      if (shift.assignments.some((item) => item.personId === parsed.toPersonId)) {
        throw new BadRequestException('toPersonId is already assigned to the shift.');
      }

      const assignment = await this.workflowRuntimeService.buildWorkflowAssignment(
        {
          type: WorkflowType.SHIFT_SWAP,
          requesterId: requester.id,
          subjectPersonIds: [parsed.fromPersonId, parsed.toPersonId],
          requesterOrganizationUnitId: shift.roster.organizationUnitId,
        },
        tx,
      );
      const created = await this.createWorkflowAndAppendCreationAudit(tx, {
        type: WorkflowType.SHIFT_SWAP,
        requesterId: requester.id,
        subjectPersonId: parsed.fromPersonId,
        assignmentId: sourceShiftAssignment.assignmentId,
        entityType: 'Shift',
        entityId: shift.id,
        reason: parsed.reason,
        requestPayload: {
          ...parsed,
          assignmentId: sourceShiftAssignment.assignmentId,
          toAssignmentId: targetEmployment.assignment.id,
        },
        assignment,
        auditAfter: {
          shiftId: shift.id,
          fromPersonId: parsed.fromPersonId,
          toPersonId: parsed.toPersonId,
        },
      });
      await this.notifications.append(tx, [
        {
          recipientId: parsed.toPersonId,
          resourceType: 'Roster',
          resourceId: shift.rosterId,
          messageCode: 'SHIFT_SWAP_CONSENT_REQUESTED',
          dedupeKey: `swap-consent:${created.id}`,
        },
      ]);

      return created;
    });

    return workflow;
  }

  async createOvertimeApprovalWorkflow(
    user: AuthenticatedIdentity,
    payload: unknown,
  ): Promise<unknown> {
    const requester = await this.personHelper.personForUser(user);
    const parsed = parseRequest(OvertimeApprovalRequestSchema, payload);
    assertCanActForPerson(user, requester.id, parsed.personId);

    const start = new Date(parsed.periodStart);
    const end = new Date(parsed.periodEnd);
    if (start > end) {
      throw new BadRequestException('periodStart must be on or before periodEnd.');
    }
    // The hours go into the account of one month.
    if (end.getTime() - start.getTime() > MAX_OVERTIME_PERIOD_MS) {
      throw new BadRequestException(
        'An overtime request covers at most one month. File one request per month.',
      );
    }

    const workflow = await this.prisma.$transaction(async (tx) => {
      await lockPolicyReadsShared(tx, WORKFLOW_ROUTING_LOCK_SCOPE);
      await lockPersonWrites(tx, [parsed.personId]);
      const period = await overtimePeriod(this.assignmentHelper, tx, {
        personId: parsed.personId,
        assignmentId: parsed.assignmentId,
        start,
        end,
      });
      const { resolved } = period;
      await assertNotYetRequested(tx, {
        assignmentId: resolved.assignment.id,
        start: period.start,
        end: period.end,
        supplement: parsed.supplement === true && HR_LIKE_ROLES.has(user.role),
      });

      const assignment = await this.workflowRuntimeService.buildWorkflowAssignment(
        {
          type: WorkflowType.OVERTIME_APPROVAL,
          requesterId: requester.id,
          subjectPersonIds: [parsed.personId],
          requesterOrganizationUnitId: resolved.organizationUnitId,
          preferredApproverId: resolved.supervisorId ?? undefined,
        },
        tx,
      );
      const created = await this.createWorkflowAndAppendCreationAudit(tx, {
        type: WorkflowType.OVERTIME_APPROVAL,
        requesterId: requester.id,
        subjectPersonId: parsed.personId,
        assignmentId: resolved.assignment.id,
        entityType: 'EmploymentAssignment',
        entityId: resolved.assignment.id,
        reason: parsed.reason,
        requestPayload: {
          ...parsed,
          assignmentId: resolved.assignment.id,
          periodStart: period.start.toISOString(),
          periodEnd: period.end.toISOString(),
        },
        assignment,
        auditAfter: {
          personId: parsed.personId,
          assignmentId: resolved.assignment.id,
          overtimeHours: parsed.overtimeHours,
        },
      });

      return created;
    });

    return workflow;
  }
}
