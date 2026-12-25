import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { BookingSource, Role, type Prisma } from '@cueq/database';
import type { CreateOnCallDeployment } from '@cueq/contracts';
import type { InboxNotificationsPort } from '../../application/ports/inbox-notifications.port.js';
import { shiftsOfPeople } from '../../application/roster/person-shifts.js';
import { assertNotAfterTomorrow } from '../../application/time/booking-horizon.js';
import { notifyUnitPlanners } from '../../application/roster/unit-planners.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import { bookingOverlapWhere } from '../../persistence/queries/booking-overlap.js';
import type {
  ClosingBlockedAttemptInput,
  ClosingLockHelper,
} from '../../platform/transactions/closing-lock.helper.js';
import { HR_LIKE_ROLES } from '../people/public.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AssignmentHelper } from '../people/public.js';
import type { TimeThresholdPolicyHelper } from '../policy/public.js';
import { bookedWork, REST_LOOKBACK_MS } from './call-out-rest.js';
import { restAfterDeploymentProblem } from './roster-availability.helper.js';

type RotationWindow = {
  personId: string;
  assignmentId: string;
  organizationUnitId: string | null;
  startTime: Date;
  endTime: Date;
};

type OnCallDeploymentDependencies = {
  prisma: PrismaService;
  auditHelper: AuditHelper;
  closingLockHelper: ClosingLockHelper;
  eventOutboxHelper: EventOutboxHelper;
  thresholds: TimeThresholdPolicyHelper;
  notifications: InboxNotificationsPort;
};

export type DeploymentContext = OnCallDeploymentDependencies & {
  user: AuthenticatedIdentity;
  actorId: string;
  /** The unit in which a lead or planner plans on-call duty. */
  actorUnitId: string;
  assignmentHelper: AssignmentHelper;
};

/** The person, appointment and interval of one call-out, as they will be stored. */
export type Call = {
  personId: string;
  assignmentId: string;
  startTime: Date;
  endTime: Date;
};

const DAY_MS = 86_400_000;

/** Everybody for their own on-call duty, leads and planners for that of their unit, HR for all. */
export function assertMayRecordCallOut(
  { user, actorId, actorUnitId }: Pick<DeploymentContext, 'user' | 'actorId' | 'actorUnitId'>,
  rotation: { personId: string; organizationUnitId: string | null },
): void {
  if (rotation.personId === actorId || HR_LIKE_ROLES.has(user.role)) return;
  const plans = user.role === Role.TEAM_LEAD || user.role === Role.SHIFT_PLANNER;
  if (plans && rotation.organizationUnitId === actorUnitId) return;
  throw new ForbiddenException(
    'Call-outs are recorded for your own on-call duty, or as lead or planner for that of your unit.',
  );
}

function assertRotationMatchesDeployment(
  rotation: RotationWindow | null,
  personId: string,
  assignmentId?: string,
): asserts rotation is RotationWindow {
  if (!rotation) {
    throw new BadRequestException('Referenced on-call rotation does not exist.');
  }
  if (rotation.personId !== personId) {
    throw new BadRequestException('Rotation personId does not match deployment personId.');
  }
  if (assignmentId && rotation.assignmentId !== assignmentId) {
    throw new BadRequestException('Rotation appointment does not match deployment appointment.');
  }
}

function deploymentEndTime(parsed: CreateOnCallDeployment, deploymentStart: Date): Date {
  const endTime = parsed.endTime
    ? new Date(parsed.endTime)
    : new Date(new Date(parsed.startTime).getTime() + 60 * 60 * 1000);
  if (endTime <= deploymentStart) {
    throw new BadRequestException('Deployment end time must be after start time.');
  }
  assertNotAfterTomorrow(deploymentStart, endTime);
  return endTime;
}

function assertDeploymentStartWithinRotation(
  rotation: RotationWindow,
  deploymentStart: Date,
): void {
  if (deploymentStart < rotation.startTime || deploymentStart > rotation.endTime) {
    throw new BadRequestException('Deployment start time must be within rotation window.');
  }
}

function assertDeploymentEndWithinRotation(rotation: RotationWindow, endTime: Date): void {
  if (endTime > rotation.endTime) {
    throw new BadRequestException('Deployment end time must be within rotation window.');
  }
}

function closingAttemptForDeployment(
  actorId: string,
  rotation: RotationWindow,
  parsed: CreateOnCallDeployment,
  deploymentStart: Date,
  endTime: Date,
): ClosingBlockedAttemptInput {
  return {
    actorId,
    organizationUnitId: rotation.organizationUnitId,
    from: deploymentStart,
    to: endTime,
    attemptedAction: 'ONCALL_DEPLOYMENT_CREATE',
    entityType: 'OnCallDeployment',
    entityId: `${parsed.rotationId}:${parsed.personId}:${parsed.startTime}`,
  };
}

async function findRotationForDeployment(
  db: Pick<PrismaService, 'onCallRotation'> | Pick<Prisma.TransactionClient, 'onCallRotation'>,
  parsed: CreateOnCallDeployment,
): Promise<RotationWindow> {
  const rotation = await db.onCallRotation.findUnique({ where: { id: parsed.rotationId } });
  assertRotationMatchesDeployment(rotation, parsed.personId, parsed.assignmentId);
  return rotation;
}

export async function assertNoOtherDeployment(
  tx: Prisma.TransactionClient,
  call: Call,
  ignoreId?: string,
): Promise<void> {
  const other = await tx.onCallDeployment.findFirst({
    where: {
      id: ignoreId ? { not: ignoreId } : undefined,
      personId: call.personId,
      startTime: { lt: call.endTime },
      endTime: { gt: call.startTime },
    },
    select: { id: true },
  });
  if (other) {
    throw new ConflictException({
      code: 'ONCALL_DEPLOYMENT_OVERLAP',
      message: 'An on-call deployment is already recorded for this time.',
    });
  }
}

export async function requireDeploymentTimeType(tx: Prisma.TransactionClient): Promise<string> {
  const timeType = await tx.timeType.findFirst({
    where: { code: 'DEPLOYMENT', isActive: true },
    select: { id: true },
  });
  if (!timeType) {
    throw new ConflictException({
      code: 'DEPLOYMENT_TIME_TYPE_MISSING',
      message:
        'The time type DEPLOYMENT is missing or switched off, so the hours cannot be counted. Ask HR to set it up.',
    });
  }
  return timeType.id;
}

/**
 * Work recorded on site is the same presence as the call-out. Its times stand; only the time type
 * changes. Anything that does not lie inside the call-out has to be sorted out first.
 */
export async function bookingsWithinDeployment(tx: Prisma.TransactionClient, call: Call) {
  const bookings = await tx.booking.findMany({
    where: bookingOverlapWhere(call),
    include: { timeType: { select: { category: true, code: true } } },
    orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
  });
  const isPresence = ({ timeType }: (typeof bookings)[number]) =>
    timeType.category === 'WORK' || timeType.category === 'DEPLOYMENT';
  const inTheWay = bookings.find(
    (booking) =>
      booking.assignmentId !== call.assignmentId ||
      !booking.endTime ||
      booking.startTime < call.startTime ||
      booking.endTime > call.endTime ||
      !(isPresence(booking) || booking.timeType.category === 'PAUSE'),
  );
  // A break alone is no presence: booking the call-out around it would count the break as work.
  const conflict = inTheWay ?? (bookings.some(isPresence) ? undefined : bookings[0]);
  if (conflict) {
    throw new ConflictException({
      code: 'DEPLOYMENT_BOOKING_OVERLAP',
      message: `Booking ${conflict.id} overlaps this deployment without lying inside it in the same appointment. Correct that booking or the deployment times.`,
      bookingId: conflict.id,
    });
  }
  return bookings;
}

export async function countAsDeployment(
  context: DeploymentContext,
  tx: Prisma.TransactionClient,
  bookings: Awaited<ReturnType<typeof bookingsWithinDeployment>>,
  timeTypeId: string,
  deploymentId: string,
): Promise<void> {
  for (const booking of bookings.filter(({ timeType }) => timeType.category === 'WORK')) {
    await tx.booking.update({ where: { id: booking.id }, data: { timeTypeId } });
    // The former values also let the terminal import recognise the punch when it is sent again.
    await context.auditHelper.appendAudit(
      {
        actorId: context.actorId,
        action: 'BOOKING_UPDATED',
        entityType: 'Booking',
        entityId: booking.id,
        before: {
          timeTypeId: booking.timeTypeId,
          startTime: booking.startTime.toISOString(),
          endTime: booking.endTime?.toISOString() ?? null,
        },
        after: {
          timeTypeId,
          assignmentId: booking.assignmentId,
          onCallDeploymentId: deploymentId,
        },
      },
      tx,
    );
    await context.eventOutboxHelper.enqueueDomainEvent(
      {
        eventType: 'booking.updated',
        aggregateType: 'Booking',
        aggregateId: booking.id,
        payload: {
          personId: booking.personId,
          assignmentId: booking.assignmentId,
          timeTypeCode: 'DEPLOYMENT',
          source: booking.source,
        },
      },
      tx,
    );
  }
}

export async function createDeploymentBooking(
  context: DeploymentContext,
  tx: Prisma.TransactionClient,
  call: Call,
  timeTypeId: string,
  deployment: { id: string; description?: string | null },
): Promise<void> {
  const booking = await tx.booking.create({
    data: { ...call, timeTypeId, source: BookingSource.MANUAL, note: deployment.description },
  });
  await context.auditHelper.appendAudit(
    {
      actorId: context.actorId,
      action: 'BOOKING_CREATED',
      entityType: 'Booking',
      entityId: booking.id,
      after: {
        // Marks the booking as made for this call-out: only such a booking moves or goes with it.
        onCallDeploymentId: deployment.id,
        personId: call.personId,
        assignmentId: call.assignmentId,
        timeTypeId,
        startTime: call.startTime.toISOString(),
        endTime: call.endTime.toISOString(),
        source: BookingSource.MANUAL,
      },
    },
    tx,
  );
  await context.eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'booking.created',
      aggregateType: 'Booking',
      aggregateId: booking.id,
      payload: {
        personId: call.personId,
        assignmentId: call.assignmentId,
        timeTypeCode: 'DEPLOYMENT',
        source: BookingSource.MANUAL,
      },
    },
    tx,
  );
}

/** A call-out recorded after publication can leave the next shift without its rest. */
export async function warnAboutNextShift(
  context: DeploymentContext,
  tx: Prisma.TransactionClient,
  call: Call,
): Promise<void> {
  const assigned = await shiftsOfPeople(tx, {
    personIds: [call.personId],
    from: new Date(call.startTime.getTime() - REST_LOOKBACK_MS),
    to: new Date(call.endTime.getTime() + DAY_MS),
    publishedOnly: true,
  });
  const next = assigned
    .map(({ shift }) => shift)
    .find((shift) => shift.startTime > call.startTime && shift.endTime > new Date());
  if (!next) return;
  const { minRestMinutes } = await context.thresholds.getThresholdsAt(next.startTime, tx);
  // Every call-out before that shift counts, not only the one just written.
  const deployments = await tx.onCallDeployment.findMany({
    where: {
      personId: call.personId,
      startTime: { lt: next.startTime },
      endTime: { gt: new Date(next.startTime.getTime() - REST_LOOKBACK_MS) },
    },
    select: { startTime: true, endTime: true },
  });
  const bookings = await bookedWork(tx, {
    personIds: [call.personId],
    from: new Date(next.startTime.getTime() - REST_LOOKBACK_MS),
    to: next.startTime,
  });
  const shifts = assigned.map(({ shift }) => shift).filter((shift) => shift.id !== next.id);
  const problem = restAfterDeploymentProblem(
    next,
    { deployments, bookings, shifts },
    minRestMinutes,
  );
  if (!problem) return;
  await notifyUnitPlanners(
    context.notifications,
    tx,
    { id: next.rosterId, organizationUnitId: next.roster.organizationUnitId },
    'ROSTER_REST_CONFLICT',
  );
}

export async function createOnCallDeployment(
  context: DeploymentContext,
  parsed: CreateOnCallDeployment,
): Promise<unknown> {
  const deploymentStart = new Date(parsed.startTime);
  const rotation = await findRotationForDeployment(context.prisma, parsed);
  assertMayRecordCallOut(context, rotation);
  assertDeploymentStartWithinRotation(rotation, deploymentStart);
  const endTime = deploymentEndTime(parsed, deploymentStart);
  assertDeploymentEndWithinRotation(rotation, endTime);
  const resolved = await context.assignmentHelper.resolveInterval(
    parsed.personId,
    deploymentStart,
    endTime,
    rotation.assignmentId,
    undefined,
    { termsAtStart: true },
  );
  if (resolved.organizationUnitId !== rotation.organizationUnitId) {
    throw new BadRequestException(
      'Deployment interval must remain within the rotation appointment organization unit.',
    );
  }
  const closingAttempt = closingAttemptForDeployment(
    context.actorId,
    rotation,
    parsed,
    deploymentStart,
    endTime,
  );
  await context.closingLockHelper.assertClosingPeriodUnlockedForRange(closingAttempt);

  return context.prisma
    .$transaction(async (tx) => {
      await context.closingLockHelper.assertClosingPeriodUnlockedForRangeInTransaction(
        {
          organizationUnitId: rotation.organizationUnitId,
          from: deploymentStart,
          to: endTime,
        },
        tx,
      );
      await lockPersonWrites(tx, [parsed.personId]);
      const currentRotation = await findRotationForDeployment(tx, parsed);
      assertDeploymentStartWithinRotation(currentRotation, deploymentStart);
      assertDeploymentEndWithinRotation(currentRotation, endTime);
      const currentEmployment = await context.assignmentHelper.assertUnchanged(
        tx,
        resolved,
        deploymentStart,
        endTime,
      );
      if (currentEmployment.assignment.id !== currentRotation.assignmentId) {
        throw new ConflictException('Rotation appointment changed; retry the deployment.');
      }
      const call: Call = {
        personId: parsed.personId,
        assignmentId: currentRotation.assignmentId,
        startTime: deploymentStart,
        endTime,
      };
      await assertNoOtherDeployment(tx, call);
      const timeTypeId = await requireDeploymentTimeType(tx);
      const recorded = await bookingsWithinDeployment(tx, call);

      const created = await tx.onCallDeployment.create({
        data: {
          ...call,
          rotationId: parsed.rotationId,
          remote: parsed.remote,
          ticketReference: parsed.ticketReference,
          eventReference: parsed.eventReference,
          description: parsed.description,
        },
      });
      if (recorded.length) {
        await countAsDeployment(context, tx, recorded, timeTypeId, created.id);
      } else {
        await createDeploymentBooking(context, tx, call, timeTypeId, created);
      }

      await context.auditHelper.appendAudit(
        {
          actorId: context.actorId,
          action: 'ONCALL_DEPLOYMENT_CREATED',
          entityType: 'OnCallDeployment',
          entityId: created.id,
          after: {
            personId: call.personId,
            assignmentId: call.assignmentId,
            startTime: call.startTime.toISOString(),
            endTime: call.endTime.toISOString(),
          },
        },
        tx,
      );
      await warnAboutNextShift(context, tx, call);

      return created;
    })
    .catch((error: unknown) =>
      context.closingLockHelper.rethrowWithDurableClosingAudit(error, closingAttempt),
    );
}
