/** Keeps a call-out in step with its DEPLOYMENT booking when that is corrected elsewhere. */
import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@cueq/database';

type Span = { startTime: Date; endTime: Date };

type DeploymentSync = { deploymentId: string; before: Span; after: Span | null };

const same = (left: Span, right: Span) =>
  left.startTime.getTime() === right.startTime.getTime() &&
  left.endTime.getTime() === right.endTime.getTime();

/**
 * The new times of a call-out, null when it goes, or undefined when it stays. `alone` says that no
 * other booked presence of the call-out is left beside the corrected booking.
 */
function syncedSpan(call: Span, before: Span, after: Span | null, alone: boolean) {
  if (!after) return alone ? null : undefined;
  if (same(call, before)) return after;
  const apart = after.endTime <= call.startTime || after.startTime >= call.endTime;
  if (apart) return alone ? after : undefined;
  return {
    startTime: after.startTime < call.startTime ? after.startTime : call.startTime,
    endTime: after.endTime > call.endTime ? after.endTime : call.endTime,
  };
}

const times = ({ startTime, endTime }: Span) => ({
  startTime: startTime.toISOString(),
  endTime: endTime.toISOString(),
});

type BookingState = { category: string; startTime: Date; endTime: Date | null };

/**
 * Keeps the call-out of a corrected booking in step; `after` is null when the booking is cancelled.
 * Returns what the audit entry of the correction has to say.
 */
export async function correctCallOut(
  tx: Prisma.TransactionClient,
  personId: string,
  before: BookingState,
  after: BookingState | null,
) {
  if (before.category !== 'DEPLOYMENT' || !before.endTime) return {};
  const stays = after?.category === 'DEPLOYMENT' && after.endTime;
  const change = await syncDeploymentWithBooking(tx, {
    personId,
    before: { startTime: before.startTime, endTime: before.endTime },
    after: stays ? { startTime: after.startTime, endTime: stays } : null,
  });
  if (!change) return {};
  return {
    callOut: {
      deploymentId: change.deploymentId,
      before: times(change.before),
      after: change.after && times(change.after),
    },
  };
}

/**
 * Moves or removes the call-out belonging to a DEPLOYMENT booking. `before` are the old times of the
 * booking; `after` the new ones, or null when it is removed or no longer counts as a call-out. The
 * caller holds the closing and person locks of both.
 */
async function syncDeploymentWithBooking(
  tx: Prisma.TransactionClient,
  input: { personId: string; before: Span; after: Span | null },
): Promise<DeploymentSync | null> {
  const { personId, before, after } = input;
  const call = await tx.onCallDeployment.findFirst({
    where: {
      personId,
      startTime: { lte: before.startTime },
      endTime: { gte: before.endTime },
    },
    select: { id: true, startTime: true, endTime: true },
  });
  if (!call) return null;
  const other = await tx.booking.findFirst({
    where: {
      personId,
      startTime: { gte: call.startTime },
      endTime: { lte: call.endTime },
      timeType: { category: 'DEPLOYMENT' },
      // Whether or not the caller has written the correction already, the booking itself is left out.
      NOT: [before, ...(after ? [after] : [])],
    },
    select: { id: true },
  });
  const next = syncedSpan(call, before, after, !other);
  if (next === undefined || (next && same(next, call))) return null;
  const change = {
    deploymentId: call.id,
    before: { startTime: call.startTime, endTime: call.endTime },
    after: next,
  };
  if (!next) {
    await tx.onCallDeployment.delete({ where: { id: call.id } });
    return change;
  }
  const clash = await tx.onCallDeployment.findFirst({
    where: {
      id: { not: call.id },
      personId,
      startTime: { lt: next.endTime },
      endTime: { gt: next.startTime },
    },
    select: { id: true },
  });
  if (clash) {
    throw new ConflictException({
      code: 'ONCALL_DEPLOYMENT_OVERLAP',
      message: 'An on-call deployment is already recorded for this time.',
    });
  }
  await tx.onCallDeployment.update({
    where: { id: call.id },
    data: { startTime: next.startTime, endTime: next.endTime },
  });
  return change;
}
