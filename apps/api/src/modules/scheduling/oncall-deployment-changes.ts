/** Corrects or removes a recorded call-out and the booked hours that stand for it. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { isBookingDurationAllowed, type UpdateOnCallDeployment } from '@cueq/contracts';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { ResolvedEmployment } from '../people/public.js';
import { assertProjectAllocationsFit } from '../projects/public.js';
import {
  assertMayRecordCallOut,
  assertNoOtherDeployment,
  bookingsWithinDeployment,
  countAsDeployment,
  createDeploymentBooking,
  requireDeploymentTimeType,
  warnAboutNextShift,
  type Call,
  type DeploymentContext,
} from './oncall-deployment.js';

type Span = { startTime: Date; endTime: Date };
type Tx = Prisma.TransactionClient;

async function loadDeployment(db: Pick<Tx, 'onCallDeployment'>, id: string) {
  const deployment = await db.onCallDeployment.findUnique({
    where: { id },
    include: { rotation: true },
  });
  if (!deployment) throw new NotFoundException('On-call deployment not found.');
  return deployment;
}
type Deployment = Awaited<ReturnType<typeof loadDeployment>>;

const sameSpan = (left: { startTime: Date; endTime: Date | null }, right: Span) =>
  left.startTime.getTime() === right.startTime.getTime() &&
  left.endTime?.getTime() === right.endTime.getTime();

const iso = ({ startTime, endTime }: Span) => ({
  startTime: startTime.toISOString(),
  endTime: endTime.toISOString(),
});

/** The DEPLOYMENT bookings lying inside the call-out. */
function deploymentBookings(tx: Tx, call: Call) {
  return tx.booking.findMany({
    where: {
      personId: call.personId,
      assignmentId: call.assignmentId,
      startTime: { gte: call.startTime },
      endTime: { lte: call.endTime },
      timeType: { category: 'DEPLOYMENT' },
    },
    include: { timeType: { select: { category: true, code: true } } },
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
  });
}
type DeploymentBooking = Awaited<ReturnType<typeof deploymentBookings>>[number];

/**
 * Runs a change for those who may record the call-out, under the closing lock of every time it
 * touches and the person lock, with the call-out as it still is.
 */
async function changeDeployment<T>(
  context: DeploymentContext,
  existing: Deployment,
  change: { action: string; ranges: Span[] },
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  const { rotation, personId, assignmentId } = existing;
  const attempts = change.ranges.map((range) => ({
    actorId: context.actorId,
    organizationUnitId: rotation.organizationUnitId,
    from: range.startTime,
    to: range.endTime,
    attemptedAction: change.action,
    entityType: 'OnCallDeployment',
    entityId: existing.id,
  }));
  const resolved: Array<{ employment: ResolvedEmployment; range: Span }> = [];
  for (const range of change.ranges) {
    const employment = await context.assignmentHelper.resolveInterval(
      personId,
      range.startTime,
      range.endTime,
      assignmentId,
      undefined,
      { termsAtStart: true },
    );
    if (employment.organizationUnitId !== rotation.organizationUnitId) {
      throw new BadRequestException(
        'Deployment interval must remain within the rotation appointment organization unit.',
      );
    }
    resolved.push({ employment, range });
  }
  // The range being checked, so that a refusal is audited under it.
  let attempt = attempts[0] as (typeof attempts)[number];
  for (attempt of attempts) {
    await context.closingLockHelper.assertClosingPeriodUnlockedForRange(attempt);
  }

  return context.prisma
    .$transaction(async (tx) => {
      for (attempt of attempts) {
        await context.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
          { organizationUnitId: rotation.organizationUnitId, from: attempt.from, to: attempt.to },
          tx,
        );
      }
      await lockPersonWrites(tx, [personId]);
      if (!sameSpan(await loadDeployment(tx, existing.id), existing)) {
        throw new ConflictException({
          code: 'ASSIGNMENT_CHANGED',
          message: 'The call-out changed meanwhile; retry the request.',
          retryable: true,
        });
      }
      for (const { employment, range } of resolved) {
        await context.assignmentHelper.assertUnchanged(
          tx,
          employment,
          range.startTime,
          range.endTime,
        );
      }
      return work(tx);
    })
    .catch((error: unknown) =>
      context.closingLockHelper.rethrowWithDurableClosingAudit(error, attempt),
    );
}

async function announceBooking(
  context: DeploymentContext,
  tx: Tx,
  booking: DeploymentBooking,
  timeTypeCode: string,
  cancelled?: true,
) {
  await context.eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'booking.updated',
      aggregateType: 'Booking',
      aggregateId: booking.id,
      payload: {
        personId: booking.personId,
        assignmentId: booking.assignmentId,
        timeTypeCode,
        source: booking.source,
        ...(cancelled ? { cancelled } : {}),
      },
    },
    tx,
  );
}

const bookingFacts = (booking: DeploymentBooking) => ({
  timeTypeId: booking.timeTypeId,
  startTime: booking.startTime.toISOString(),
  endTime: booking.endTime?.toISOString() ?? null,
});

/** Moves the booking made for the call-out; nothing else may then lie in the new times. */
async function moveBooking(
  context: DeploymentContext,
  tx: Tx,
  booking: DeploymentBooking,
  next: Call,
  reason: string,
) {
  const other = await tx.booking.findFirst({
    where: { AND: [bookingOverlapWhere(next), { id: { not: booking.id } }] },
    select: { id: true },
  });
  if (other) refuseBooking(other.id);
  const { startTime, endTime } = next;
  await assertProjectAllocationsFit(tx, booking.id, startTime, endTime);
  await tx.booking.update({ where: { id: booking.id }, data: { startTime, endTime } });
  await context.auditHelper.appendAudit(
    {
      actorId: context.actorId,
      action: 'BOOKING_UPDATED',
      entityType: 'Booking',
      entityId: booking.id,
      before: bookingFacts(booking),
      after: { ...bookingFacts(booking), ...iso(next) },
      reason,
    },
    tx,
  );
  await announceBooking(context, tx, booking, booking.timeType.code);
}

function refuseBooking(bookingId: string): never {
  throw new ConflictException({
    code: 'DEPLOYMENT_BOOKING_OVERLAP',
    message: `Booking ${bookingId} overlaps this deployment without lying inside it in the same appointment. Correct that booking or the deployment times.`,
    bookingId,
  });
}

/**
 * What the audit entries say about the bookings of a call-out: which were made for it, and which
 * time type the punches had that it re-typed. Everything else was booked on its own account.
 */
async function bookingOrigins(tx: Tx, deploymentId: string, bookings: DeploymentBooking[]) {
  const entries = await tx.auditEntry.findMany({
    where: {
      entityType: 'Booking',
      action: { in: ['BOOKING_CREATED', 'BOOKING_UPDATED'] },
      entityId: { in: bookings.map(({ id }) => id) },
    },
    select: { action: true, entityId: true, before: true, after: true },
  });
  const madeForIt = new Set<string>();
  const formerTimeTypes = new Map<string, string>();
  for (const { action, entityId, before, after } of entries) {
    if (Reflect.get(Object(after), 'onCallDeploymentId') !== deploymentId) continue;
    const former: unknown = Reflect.get(Object(before), 'timeTypeId');
    if (action === 'BOOKING_CREATED') madeForIt.add(entityId);
    else if (typeof former === 'string') formerTimeTypes.set(entityId, former);
  }
  return { madeForIt, formerTimeTypes };
}

/**
 * The booking made for the call-out moves with it. Punches inside stand as measured, so the new
 * times must still hold them; work found inside now counts as part of the call-out. Otherwise
 * somebody could change their own recorded time without a request.
 */
async function moveBookedHours(
  context: DeploymentContext,
  tx: Tx,
  change: { deployment: Deployment; next: Call; reason: string },
) {
  const { deployment, next, reason } = change;
  const own = await deploymentBookings(tx, deployment);
  const { madeForIt } = await bookingOrigins(tx, deployment.id, own);
  const made = own.find((booking) => madeForIt.has(booking.id) && sameSpan(booking, deployment));
  if (made) return moveBooking(context, tx, made, next, reason);

  const stray = own.find(
    ({ startTime, endTime }) => startTime < next.startTime || !endTime || endTime > next.endTime,
  );
  if (stray) refuseBooking(stray.id);
  const timeTypeId = await requireDeploymentTimeType(tx);
  const inside = await bookingsWithinDeployment(tx, next);
  if (inside.length) {
    await countAsDeployment(context, tx, inside, timeTypeId, deployment.id);
  } else {
    await createDeploymentBooking(context, tx, next, timeTypeId, deployment);
  }
}

function correctedTimes(deployment: Deployment, parsed: UpdateOnCallDeployment): Span {
  const next = {
    startTime: parsed.startTime ? new Date(parsed.startTime) : deployment.startTime,
    endTime: parsed.endTime ? new Date(parsed.endTime) : deployment.endTime,
  };
  if (sameSpan(next, deployment)) return next;
  if (next.endTime <= next.startTime || !isBookingDurationAllowed(next.startTime, next.endTime)) {
    throw new BadRequestException('Deployment end time must be after start time, within 7 days.');
  }
  assertNotAfterTomorrow(next.startTime, next.endTime);
  const { rotation } = deployment;
  if (next.startTime < rotation.startTime || next.endTime > rotation.endTime) {
    throw new BadRequestException('Deployment times must be within rotation window.');
  }
  return next;
}

export async function updateOnCallDeployment(
  context: DeploymentContext,
  deploymentId: string,
  parsed: UpdateOnCallDeployment,
) {
  const existing = await loadDeployment(context.prisma, deploymentId);
  assertMayRecordCallOut(context, existing.rotation);
  const times = correctedTimes(existing, parsed);
  const moved = !sameSpan(times, existing);
  const ranges = [{ startTime: existing.startTime, endTime: existing.endTime }];
  if (moved) ranges.push(times);

  return changeDeployment(
    context,
    existing,
    { action: 'ONCALL_DEPLOYMENT_UPDATE', ranges },
    async (tx) => {
      const { personId, assignmentId } = existing;
      const next: Call = { personId, assignmentId, ...times };
      if (moved) {
        await assertNoOtherDeployment(tx, next, existing.id);
        await moveBookedHours(context, tx, { deployment: existing, next, reason: parsed.reason });
      }
      const details = {
        remote: parsed.remote,
        ticketReference: parsed.ticketReference,
        description: parsed.description,
      };
      const updated = await tx.onCallDeployment.update({
        where: { id: existing.id },
        data: { ...times, ...details },
      });
      await context.auditHelper.appendAudit(
        {
          actorId: context.actorId,
          action: 'ONCALL_DEPLOYMENT_UPDATED',
          entityType: 'OnCallDeployment',
          entityId: existing.id,
          before: {
            ...iso(existing),
            remote: existing.remote,
            ticketReference: existing.ticketReference,
            description: existing.description,
          },
          after: { personId, assignmentId, ...iso(times), ...details },
          reason: parsed.reason,
        },
        tx,
      );
      if (moved) await warnAboutNextShift(context, tx, next);
      return updated;
    },
  );
}

async function restoreBooking(
  context: DeploymentContext,
  tx: Tx,
  booking: DeploymentBooking,
  timeTypeId: string,
  reason: string,
) {
  await tx.booking.update({ where: { id: booking.id }, data: { timeTypeId } });
  await context.auditHelper.appendAudit(
    {
      actorId: context.actorId,
      action: 'BOOKING_UPDATED',
      entityType: 'Booking',
      entityId: booking.id,
      before: bookingFacts(booking),
      after: { ...bookingFacts(booking), timeTypeId },
      reason,
    },
    tx,
  );
  const timeType = await tx.timeType.findUnique({
    where: { id: timeTypeId },
    select: { code: true },
  });
  await announceBooking(context, tx, booking, timeType?.code ?? booking.timeType.code);
}

async function removeBooking(
  context: DeploymentContext,
  tx: Tx,
  booking: DeploymentBooking,
  reason: string,
) {
  const bookingId = booking.id;
  const allocated = await tx.projectTimeAllocation.aggregate({
    where: { bookingId },
    _sum: { minutes: true },
  });
  if (allocated._sum.minutes) {
    throw new ConflictException({
      code: 'DEPLOYMENT_BOOKING_ALLOCATED',
      message:
        'Hours of this call-out are allocated to a project. Release the allocation, then remove the call-out.',
    });
  }
  // Released allocations stay as empty rows that still point at the booking.
  await tx.projectTimeAllocation.deleteMany({ where: { bookingId } });
  await tx.booking.delete({ where: { id: bookingId } });
  await context.auditHelper.appendAudit(
    {
      actorId: context.actorId,
      action: 'BOOKING_DELETED',
      entityType: 'Booking',
      entityId: bookingId,
      before: { ...bookingFacts(booking), personId: booking.personId },
      reason,
    },
    tx,
  );
  await announceBooking(context, tx, booking, booking.timeType.code, true);
}

/**
 * Punches that were re-typed for the call-out get their time type back, the booking made for it
 * goes, and punches recorded as a deployment in the first place stand.
 */
async function withdrawBookedHours(
  context: DeploymentContext,
  tx: Tx,
  deployment: Deployment,
  reason: string,
) {
  const own = await deploymentBookings(tx, deployment);
  const { madeForIt, formerTimeTypes } = await bookingOrigins(tx, deployment.id, own);
  for (const booking of own) {
    const timeTypeId = formerTimeTypes.get(booking.id);
    if (timeTypeId) {
      await restoreBooking(context, tx, booking, timeTypeId, reason);
    } else if (madeForIt.has(booking.id)) {
      await removeBooking(context, tx, booking, reason);
    }
  }
}

export async function deleteOnCallDeployment(
  context: DeploymentContext,
  deploymentId: string,
  reason: string,
) {
  const existing = await loadDeployment(context.prisma, deploymentId);
  assertMayRecordCallOut(context, existing.rotation);

  return changeDeployment(
    context,
    existing,
    {
      action: 'ONCALL_DEPLOYMENT_DELETE',
      ranges: [{ startTime: existing.startTime, endTime: existing.endTime }],
    },
    async (tx) => {
      await withdrawBookedHours(context, tx, existing, reason);
      await tx.onCallDeployment.delete({ where: { id: existing.id } });
      await context.auditHelper.appendAudit(
        {
          actorId: context.actorId,
          action: 'ONCALL_DEPLOYMENT_DELETED',
          entityType: 'OnCallDeployment',
          entityId: existing.id,
          before: {
            personId: existing.personId,
            assignmentId: existing.assignmentId,
            ...iso(existing),
          },
          reason,
        },
        tx,
      );
      return { deleted: true as const, deploymentId: existing.id };
    },
  );
}
