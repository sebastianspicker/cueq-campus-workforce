/** Prepares transactional write guards before a workflow decision is applied. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AbsenceStatus, type Prisma, type Role, WorkflowType } from '@cueq/database';
import {
  AbsenceChangeRequestPayloadSchema,
  BookingCorrectionPayloadSchema,
  isBookingDurationAllowed,
  MissingBookingPayloadSchema,
  OvertimeApprovalPayloadSchema,
  ShiftSwapRequestSchema,
} from '@cueq/contracts';
import type { ClosingBlockedAttemptInput } from '../../platform/transactions/closing-lock.helper.js';
import type { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';
import {
  lockPersonWrites,
  lockRosterWrites,
} from '../../platform/transactions/transaction-lock.helper.js';

type DecisionWorkflowScope = {
  assignmentId: string | null;
  type: WorkflowType;
  entityType: string;
  entityId: string;
  requestPayload: unknown;
};

type GuardedRange = { from: Date; to: Date };

type GuardDependencies = Pick<
  ClosingLockHelper,
  'assertClosingPeriodUnlockedForRangeInTransaction'
>;

export type WorkflowDecisionGuardContext = {
  tx: Prisma.TransactionClient;
  workflowId: string;
  requestedAction: string;
  actorId: string;
  actorRole: Role;
  closingLockHelper: GuardDependencies;
  assignmentHelper: AssignmentHelper;
  recordBlockedAttempt: (attempt: ClosingBlockedAttemptInput) => void;
};

type ScopedGuardContext = Omit<WorkflowDecisionGuardContext, 'workflowId'> & {
  scope: DecisionWorkflowScope;
};

type BookingForCorrection = {
  personId: string;
  assignmentId: string;
  startTime: Date;
  endTime: Date | null;
};

/**
 * Applies closing-period and concurrent-write guards in the same order as the
 * decision mutation that follows. All database work is intentionally serial.
 */
export async function prepareDecisionGuards(
  context: WorkflowDecisionGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const workflowScope = await context.tx.workflowInstance.findUnique({
    where: { id: context.workflowId },
    select: {
      assignmentId: true,
      type: true,
      entityType: true,
      entityId: true,
      requestPayload: true,
    },
  });
  if (!workflowScope) return null;

  const guardContext: ScopedGuardContext = {
    ...context,
    scope: workflowScope as DecisionWorkflowScope,
  };
  return (
    (await guardBookingCorrection(guardContext)) ??
    (await guardMissingBooking(guardContext)) ??
    (await guardAbsence(guardContext)) ??
    (await guardShiftSwap(guardContext)) ??
    guardOvertime(guardContext)
  );
}

async function guardBookingCorrection(
  context: ScopedGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const { scope } = context;
  if (!isBookingCorrectionApproval(scope, context.requestedAction)) return null;

  const correction = BookingCorrectionPayloadSchema.parse(scope.requestPayload ?? {});
  const booking = await loadBookingForCorrection(context.tx, scope.entityId);
  if (!scope.assignmentId || scope.assignmentId !== booking.assignmentId) {
    throw new BadRequestException('Booking appointment does not match its workflow.');
  }
  assertCorrectionMatchesBooking(correction, booking, scope.entityId);
  const ranges = correctionRanges(booking, correction);
  const resolvedRanges = await Promise.all(
    ranges.map(async (range) => ({
      range,
      resolved: await context.assignmentHelper.resolveInterval(
        booking.personId,
        range.from,
        range.to > range.from ? range.to : undefined,
        booking.assignmentId,
        context.tx,
        { termsAtStart: true },
      ),
    })),
  );
  const blockedAttempt = await guardBookingRanges({
    ...context,
    ranges: resolvedRanges,
  });
  await lockPersonWrites(context.tx, [booking.personId]);
  await assertBookingUnchanged(context.tx, scope.entityId, booking);
  for (const resolvedRange of resolvedRanges) {
    await context.assignmentHelper.assertUnchanged(
      context.tx,
      resolvedRange.resolved,
      resolvedRange.range.from,
      resolvedRange.range.to > resolvedRange.range.from ? resolvedRange.range.to : undefined,
    );
  }
  return blockedAttempt;
}

async function guardMissingBooking(
  context: ScopedGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const { scope } = context;
  if (
    scope.type !== WorkflowType.BOOKING_CORRECTION ||
    scope.entityType !== 'EmploymentAssignment' ||
    context.requestedAction !== 'APPROVE'
  ) {
    return null;
  }
  const missing = MissingBookingPayloadSchema.parse(scope.requestPayload ?? {});
  if (missing.assignmentId !== scope.assignmentId) {
    throw new BadRequestException('Booking appointment does not match its workflow.');
  }
  const range = { from: new Date(missing.startTime), to: new Date(missing.endTime) };
  const resolved = await context.assignmentHelper.resolveInterval(
    missing.personId,
    range.from,
    range.to,
    missing.assignmentId,
    context.tx,
    { termsAtStart: true },
  );
  const attempt = await guardBookingRanges({ ...context, ranges: [{ range, resolved }] });
  await lockPersonWrites(context.tx, [missing.personId]);
  return attempt;
}

function isBookingCorrectionApproval(scope: DecisionWorkflowScope, action: string): boolean {
  return (
    scope.type === WorkflowType.BOOKING_CORRECTION &&
    scope.entityType === 'Booking' &&
    action === 'APPROVE'
  );
}

async function loadBookingForCorrection(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<BookingForCorrection> {
  const booking = await tx.booking.findUnique({
    where: { id },
    select: {
      personId: true,
      assignmentId: true,
      startTime: true,
      endTime: true,
    },
  });
  if (!booking) throw new NotFoundException('Booking not found for approved correction.');
  return booking;
}

function assertCorrectionMatchesBooking(
  correction: { bookingId: string; assignmentId?: string; startTime?: string; endTime?: string },
  booking: Pick<BookingForCorrection, 'assignmentId' | 'startTime' | 'endTime'>,
  bookingId: string,
): void {
  if (correction.bookingId !== bookingId) {
    throw new BadRequestException('Booking correction payload does not match its workflow target.');
  }
  if (correction.assignmentId && correction.assignmentId !== booking.assignmentId) {
    throw new BadRequestException('Booking correction appointment does not match its booking.');
  }
  const startTime = correction.startTime ? new Date(correction.startTime) : booking.startTime;
  const endTime = correction.endTime ? new Date(correction.endTime) : booking.endTime;
  if (endTime && startTime >= endTime) {
    throw new BadRequestException('Corrected booking endTime must be after startTime.');
  }
  if (endTime && !isBookingDurationAllowed(startTime, endTime)) {
    throw new BadRequestException('Corrected booking duration must not exceed 7 days.');
  }
}

function correctionRanges(
  booking: Pick<BookingForCorrection, 'startTime' | 'endTime'>,
  correction: { startTime?: string; endTime?: string },
): GuardedRange[] {
  const startTime = correction.startTime ? new Date(correction.startTime) : booking.startTime;
  const endTime = correction.endTime ? new Date(correction.endTime) : booking.endTime;
  const candidates = [
    { from: booking.startTime, to: booking.endTime ?? booking.startTime },
    { from: startTime, to: endTime ?? startTime },
  ];
  const uniqueRanges = new Map<string, GuardedRange>();
  for (const range of candidates) {
    uniqueRanges.set(`${range.from.getTime()}:${range.to.getTime()}`, range);
  }
  return [...uniqueRanges.values()].sort(
    (left, right) =>
      left.from.getTime() - right.from.getTime() || left.to.getTime() - right.to.getTime(),
  );
}

async function guardBookingRanges(
  context: ScopedGuardContext & {
    ranges: Array<{ range: GuardedRange; resolved: ResolvedEmployment }>;
  },
): Promise<ClosingBlockedAttemptInput> {
  let latestAttempt: ClosingBlockedAttemptInput | null = null;
  for (const item of context.ranges) {
    const range = item.range;
    latestAttempt = blockedAttempt({
      actorId: context.actorId,
      organizationUnitId: item.resolved.organizationUnitId,
      range,
      attemptedAction: 'WORKFLOW_BOOKING_CORRECTION_APPROVE',
      entityType: context.scope.entityType,
      entityId: context.scope.entityId,
    });
    context.recordBlockedAttempt(latestAttempt);
    await context.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
      { organizationUnitId: item.resolved.organizationUnitId, ...range },
      context.tx,
    );
  }
  if (!latestAttempt) {
    throw new Error('Booking correction requires at least one guarded time range.');
  }
  return latestAttempt;
}

async function assertBookingUnchanged(
  tx: Prisma.TransactionClient,
  bookingId: string,
  expected: BookingForCorrection,
): Promise<void> {
  const current = await loadBookingForCorrection(tx, bookingId);
  if (bookingsMatch(current, expected)) return;

  throw new ConflictException({
    code: 'BOOKING_CHANGED',
    message: 'Booking changed while preparing the correction; retry the workflow decision.',
    retryable: true,
  });
}

function bookingsMatch(current: BookingForCorrection, expected: BookingForCorrection): boolean {
  return (
    current.personId === expected.personId &&
    current.assignmentId === expected.assignmentId &&
    current.startTime.getTime() === expected.startTime.getTime() &&
    current.endTime?.getTime() === expected.endTime?.getTime()
  );
}

async function guardAbsence(
  context: ScopedGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const { scope } = context;
  if (
    scope.entityType !== 'Absence' ||
    !['APPROVE', 'REJECT', 'CANCEL'].includes(context.requestedAction)
  ) {
    return null;
  }
  const absence = await context.tx.absence.findUnique({
    where: { id: scope.entityId },
    select: {
      personId: true,
      assignmentId: true,
      startDate: true,
      endDate: true,
      status: true,
    },
  });
  if (!absence) return null;
  if (!scope.assignmentId || scope.assignmentId !== absence.assignmentId) {
    throw new BadRequestException('Absence appointment does not match its workflow.');
  }

  // A request still open counts nowhere, so closing it needs no open month.
  if (context.requestedAction !== 'APPROVE' && absence.status === AbsenceStatus.REQUESTED) {
    await lockPersonWrites(context.tx, [absence.personId]);
    return null;
  }

  const request = AbsenceChangeRequestPayloadSchema.safeParse(scope.requestPayload);
  // Only approving a change request touches the absence, and only the days it takes back.
  if (request.success && context.requestedAction !== 'APPROVE') return null;
  const range = request.success
    ? { from: new Date(request.data.removeFrom), to: new Date(request.data.removeTo) }
    : { from: absence.startDate, to: absence.endDate };
  const resolved = await context.assignmentHelper.resolveInterval(
    absence.personId,
    range.from,
    new Date(range.to.getTime() + 86_400_000),
    absence.assignmentId,
    context.tx,
  );
  const attempt = blockedAttempt({
    actorId: context.actorId,
    organizationUnitId: resolved.organizationUnitId,
    range,
    attemptedAction: `WORKFLOW_ABSENCE_${context.requestedAction}`,
    entityType: 'Absence',
    entityId: scope.entityId,
  });
  context.recordBlockedAttempt(attempt);
  await guardPersonRange({
    ...context,
    personId: absence.personId,
    resolved,
    resolvedTo: new Date(range.to.getTime() + 86_400_000),
    range,
    // The checklist lists the open request, and HR must not have to reopen the month for it.
    allowFirstReview: !request.success && HR_LIKE_ROLES.has(context.actorRole),
  });
  return attempt;
}

async function guardShiftSwap(
  context: ScopedGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const { scope } = context;
  if (
    scope.type !== WorkflowType.SHIFT_SWAP ||
    scope.entityType !== 'Shift' ||
    context.requestedAction !== 'APPROVE'
  ) {
    return null;
  }
  const swap = ShiftSwapRequestSchema.parse(scope.requestPayload ?? {});
  if (!scope.assignmentId || (swap.assignmentId && swap.assignmentId !== scope.assignmentId)) {
    throw new BadRequestException('Shift-swap appointment does not match its workflow.');
  }
  const shiftId = swap.shiftId || scope.entityId;
  const shift = await context.tx.shift.findUnique({
    where: { id: shiftId },
    select: {
      rosterId: true,
      startTime: true,
      endTime: true,
      roster: { select: { organizationUnitId: true } },
    },
  });
  if (!shift) return null;

  const range = { from: shift.startTime, to: shift.endTime };
  const attempt = blockedAttempt({
    actorId: context.actorId,
    organizationUnitId: shift.roster.organizationUnitId,
    range,
    attemptedAction: 'WORKFLOW_SHIFT_SWAP_APPROVE',
    entityType: 'Shift',
    entityId: shiftId,
  });
  context.recordBlockedAttempt(attempt);
  await context.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
    { organizationUnitId: shift.roster.organizationUnitId, ...range },
    context.tx,
  );
  await lockRosterWrites(context.tx, [shift.rosterId]);
  await lockPersonWrites(context.tx, [swap.fromPersonId, swap.toPersonId]);
  const sourceAssignment = await context.tx.shiftAssignment.findUnique({
    where: { shiftId_personId: { shiftId, personId: swap.fromPersonId } },
  });
  if (!sourceAssignment || sourceAssignment.assignmentId !== scope.assignmentId) {
    throw new ConflictException({
      code: 'SHIFT_SWAP_SOURCE_CHANGED',
      message: 'Shift-swap source appointment changed; retry the workflow decision.',
      retryable: true,
    });
  }
  const [sourceEmployment, targetEmployment] = await Promise.all([
    context.assignmentHelper.resolveInterval(
      swap.fromPersonId,
      shift.startTime,
      shift.endTime,
      sourceAssignment.assignmentId,
      context.tx,
      { termsAtStart: true },
    ),
    context.assignmentHelper.resolveInterval(
      swap.toPersonId,
      shift.startTime,
      shift.endTime,
      swap.toAssignmentId,
      context.tx,
      { termsAtStart: true },
    ),
  ]);
  if (
    sourceEmployment.organizationUnitId !== shift.roster.organizationUnitId ||
    targetEmployment.organizationUnitId !== shift.roster.organizationUnitId
  ) {
    throw new BadRequestException('Shift-swap appointments do not match the roster unit.');
  }
  return attempt;
}

async function guardOvertime(
  context: ScopedGuardContext,
): Promise<ClosingBlockedAttemptInput | null> {
  const { scope } = context;
  if (scope.type !== WorkflowType.OVERTIME_APPROVAL || context.requestedAction !== 'APPROVE') {
    return null;
  }
  const overtime = OvertimeApprovalPayloadSchema.parse(scope.requestPayload ?? {});
  if (
    !scope.assignmentId ||
    (overtime.assignmentId && overtime.assignmentId !== scope.assignmentId)
  ) {
    throw new BadRequestException('Overtime appointment does not match its workflow.');
  }

  const range = { from: new Date(overtime.periodStart), to: new Date(overtime.periodEnd) };
  // As when it was filed: the appointment covers the period, unit and terms are of its last day.
  await context.assignmentHelper.selectAssignment(
    overtime.personId,
    scope.assignmentId,
    context.tx,
    range.from,
    range.to,
  );
  const lastInstant = new Date(range.to.getTime() - 1);
  const resolved = await context.assignmentHelper.resolveInterval(
    overtime.personId,
    lastInstant,
    undefined,
    scope.assignmentId,
    context.tx,
  );
  const attempt = blockedAttempt({
    actorId: context.actorId,
    organizationUnitId: resolved.organizationUnitId,
    range,
    attemptedAction: 'WORKFLOW_OVERTIME_APPROVE',
    entityType: scope.entityType,
    entityId: scope.entityId,
  });
  context.recordBlockedAttempt(attempt);
  await guardPersonRange({
    ...context,
    personId: overtime.personId,
    resolved,
    resolvedFrom: lastInstant,
    range,
  });
  return attempt;
}

function blockedAttempt(input: {
  actorId: string;
  organizationUnitId: string | null;
  range: GuardedRange;
  attemptedAction: string;
  entityType: string;
  entityId: string;
}): ClosingBlockedAttemptInput {
  const { range, ...attempt } = input;
  return { ...attempt, ...range };
}

async function guardPersonRange(
  context: ScopedGuardContext & {
    personId: string;
    resolved: ResolvedEmployment;
    /** The interval the terms were resolved over; the range itself unless said otherwise. */
    resolvedFrom?: Date;
    resolvedTo?: Date;
    range: GuardedRange;
    allowFirstReview?: boolean;
  },
): Promise<void> {
  await context.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
    {
      organizationUnitId: context.resolved.organizationUnitId,
      ...context.range,
      allowFirstReview: context.allowFirstReview,
    },
    context.tx,
  );
  await lockPersonWrites(context.tx, [context.personId]);
  await context.assignmentHelper.assertUnchanged(
    context.tx,
    context.resolved,
    context.resolvedFrom ?? context.range.from,
    context.resolvedTo,
  );
}
