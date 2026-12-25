import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Role, type Prisma } from '@cueq/database';
import type { CreateOnCallRotation, UpdateOnCallRotation } from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import { lockPersonWrites } from '../../platform/transactions/transaction-lock.helper.js';
import type { AssignmentHelper, ResolvedEmployment } from '../people/public.js';
import { addDays, berlinDate } from '../attendance/public.js';
import { absenceDuring } from './roster-availability.helper.js';

type OnCallRotationMutationDependencies = {
  prisma: PrismaService;
  auditHelper: AuditHelper;
};

type RotationMutationContext = OnCallRotationMutationDependencies & {
  user: AuthenticatedIdentity;
  actorId: string;
  assignmentHelper: Pick<AssignmentHelper, 'assertUnchanged'>;
};

function assertRotationOrganizationScope(
  user: AuthenticatedIdentity,
  actorOrganizationUnitId: string | null,
  organizationUnitId: string,
  action: 'create' | 'update' | 'delete',
): void {
  if (
    (user.role === Role.TEAM_LEAD || user.role === Role.SHIFT_PLANNER) &&
    organizationUnitId !== actorOrganizationUnitId
  ) {
    throw new ForbiddenException(
      `Team leads and shift planners can only ${action} rotations in their own unit.`,
    );
  }
}

export function assertCanCreateOnCallRotationInOrganization(
  user: AuthenticatedIdentity,
  actorOrganizationUnitId: string | null,
  organizationUnitId: string,
): void {
  assertRotationOrganizationScope(user, actorOrganizationUnitId, organizationUnitId, 'create');
}

type Window = { personId: string; assignmentId: string; startTime: Date; endTime: Date };

/** One person is on call once: not in two units, and not twice by a repeated click. */
async function assertNoOverlappingRotation(
  tx: Prisma.TransactionClient,
  rotation: Window,
  ignoreId?: string,
): Promise<void> {
  const other = await tx.onCallRotation.findFirst({
    where: {
      id: ignoreId ? { not: ignoreId } : undefined,
      personId: rotation.personId,
      startTime: { lt: rotation.endTime },
      endTime: { gt: rotation.startTime },
    },
    select: { id: true },
  });
  if (other) {
    throw new ConflictException({
      code: 'ONCALL_ROTATION_OVERLAP',
      message:
        'This person already has an on-call rotation at this time. Change or remove that one first.',
    });
  }
}

/** The same rule as for shifts: nobody is planned while away. */
async function assertNotAbsent(tx: Prisma.TransactionClient, rotation: Window): Promise<void> {
  // A day on each side covers the difference between Berlin and the stored UTC dates.
  const absences = await tx.absence.findMany({
    where: {
      personId: rotation.personId,
      status: 'APPROVED',
      startDate: { lte: new Date(addDays(berlinDate(rotation.endTime), 1)) },
      endDate: { gte: new Date(addDays(berlinDate(rotation.startTime), -1)) },
    },
    select: { id: true, assignmentId: true, type: true, startDate: true, endDate: true },
  });
  if (absenceDuring(absences, rotation.assignmentId, rotation.startTime, rotation.endTime)) {
    throw new ConflictException({
      code: 'ONCALL_ABSENCE_CONFLICT',
      message: 'This person has an approved absence during the rotation. Choose other days.',
    });
  }
}

const rotationStarted = () =>
  new ConflictException({
    code: 'ONCALL_ROTATION_STARTED',
    message: 'This rotation has already started. It can only be ended earlier.',
  });

/** What happened on call stays as it was: a started rotation is only cut short. */
function assertMayChange(
  current: { startTime: Date; endTime: Date; rotationType: string },
  next: { startTime: Date; endTime: Date; rotationType?: string },
): void {
  const now = new Date();
  if (current.startTime > now) return;
  const endsEarlier = next.endTime < current.endTime && next.endTime >= now;
  if (
    next.startTime.getTime() !== current.startTime.getTime() ||
    (next.rotationType && next.rotationType !== current.rotationType) ||
    (next.endTime.getTime() !== current.endTime.getTime() && !endsEarlier)
  ) {
    throw rotationStarted();
  }
}

async function createRotation(
  tx: Prisma.TransactionClient,
  parsed: CreateOnCallRotation,
  assignmentId: string,
) {
  return tx.onCallRotation.create({
    data: {
      personId: parsed.personId,
      assignmentId,
      organizationUnitId: parsed.organizationUnitId,
      startTime: new Date(parsed.startTime),
      endTime: new Date(parsed.endTime),
      rotationType: parsed.rotationType,
      note: parsed.note,
    },
  });
}

async function appendRotationCreatedAudit(
  auditHelper: AuditHelper,
  actorId: string,
  rotation: {
    id: string;
    personId: string;
    assignmentId: string;
    organizationUnitId: string;
    startTime: Date;
    endTime: Date;
    rotationType: string;
  },
  tx: Prisma.TransactionClient,
): Promise<void> {
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'ONCALL_ROTATION_CREATED',
      entityType: 'OnCallRotation',
      entityId: rotation.id,
      after: {
        personId: rotation.personId,
        assignmentId: rotation.assignmentId,
        organizationUnitId: rotation.organizationUnitId,
        startTime: rotation.startTime.toISOString(),
        endTime: rotation.endTime.toISOString(),
        rotationType: rotation.rotationType,
      },
    },
    tx,
  );
}

export async function createOnCallRotationMutation(
  context: RotationMutationContext,
  parsed: CreateOnCallRotation,
  resolved: ResolvedEmployment,
): Promise<unknown> {
  return context.prisma.$transaction(async (tx) => {
    await lockPersonWrites(tx, [parsed.personId]);
    const current = await context.assignmentHelper.assertUnchanged(
      tx,
      resolved,
      new Date(parsed.startTime),
      new Date(parsed.endTime),
    );
    if (current.organizationUnitId !== parsed.organizationUnitId) {
      throw new BadRequestException(
        'On-call rotation organizationUnitId must match the effective appointment term.',
      );
    }

    const window = {
      personId: parsed.personId,
      assignmentId: current.assignment.id,
      startTime: new Date(parsed.startTime),
      endTime: new Date(parsed.endTime),
    };
    await assertNoOverlappingRotation(tx, window);
    await assertNotAbsent(tx, window);

    const rotation = await createRotation(tx, parsed, current.assignment.id);
    await appendRotationCreatedAudit(context.auditHelper, context.actorId, rotation, tx);

    return rotation;
  });
}

async function assertRotationStillContainsDeployments(
  tx: Prisma.TransactionClient,
  rotationId: string,
  nextStartTime: Date,
  nextEndTime: Date,
): Promise<void> {
  const excludedDeployment = await tx.onCallDeployment.findFirst({
    where: {
      rotationId,
      OR: [{ startTime: { lt: nextStartTime } }, { endTime: { gt: nextEndTime } }],
    },
    select: { id: true },
  });
  if (excludedDeployment) {
    throw new BadRequestException('Rotation window cannot exclude an existing on-call deployment.');
  }
}

async function updateRotation(
  tx: Prisma.TransactionClient,
  rotationId: string,
  parsed: UpdateOnCallRotation,
) {
  return tx.onCallRotation.update({
    where: { id: rotationId },
    data: {
      startTime: parsed.startTime ? new Date(parsed.startTime) : undefined,
      endTime: parsed.endTime ? new Date(parsed.endTime) : undefined,
      rotationType: parsed.rotationType,
      note: parsed.note,
    },
  });
}

async function appendRotationUpdatedAudit(
  auditHelper: AuditHelper,
  actorId: string,
  current: { startTime: Date; endTime: Date; rotationType: string },
  updated: { id: string; startTime: Date; endTime: Date; rotationType: string },
  tx: Prisma.TransactionClient,
): Promise<void> {
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'ONCALL_ROTATION_UPDATED',
      entityType: 'OnCallRotation',
      entityId: updated.id,
      before: {
        startTime: current.startTime.toISOString(),
        endTime: current.endTime.toISOString(),
        rotationType: current.rotationType,
      },
      after: {
        startTime: updated.startTime.toISOString(),
        endTime: updated.endTime.toISOString(),
        rotationType: updated.rotationType,
      },
    },
    tx,
  );
}

export async function updateOnCallRotationMutation(
  context: RotationMutationContext,
  rotationId: string,
  existing: { personId: string },
  actorOrganizationUnitId: string | null,
  parsed: UpdateOnCallRotation,
  resolved: ResolvedEmployment,
): Promise<unknown> {
  return context.prisma.$transaction(async (tx) => {
    await lockPersonWrites(tx, [existing.personId]);
    const current = await tx.onCallRotation.findUnique({ where: { id: rotationId } });
    if (!current) {
      throw new NotFoundException('On-call rotation not found.');
    }
    if (current.assignmentId !== resolved.assignment.id) {
      throw new BadRequestException('On-call rotation appointment changed; retry the update.');
    }

    assertRotationOrganizationScope(
      context.user,
      actorOrganizationUnitId,
      current.organizationUnitId,
      'update',
    );

    const nextStartTime = parsed.startTime ? new Date(parsed.startTime) : current.startTime;
    const nextEndTime = parsed.endTime ? new Date(parsed.endTime) : current.endTime;
    if (nextStartTime >= nextEndTime) {
      throw new BadRequestException('startTime must be before endTime.');
    }
    const currentEmployment = await context.assignmentHelper.assertUnchanged(
      tx,
      resolved,
      nextStartTime,
      nextEndTime,
    );
    if (currentEmployment.organizationUnitId !== current.organizationUnitId) {
      throw new BadRequestException(
        'Updated rotation window must remain within its appointment organization unit.',
      );
    }

    assertMayChange(current, {
      startTime: nextStartTime,
      endTime: nextEndTime,
      rotationType: parsed.rotationType,
    });
    // Shortening can only remove conflicts, so it is never refused for one.
    if (nextStartTime < current.startTime || nextEndTime > current.endTime) {
      const window = {
        personId: current.personId,
        assignmentId: current.assignmentId,
        startTime: nextStartTime,
        endTime: nextEndTime,
      };
      await assertNoOverlappingRotation(tx, window, current.id);
      await assertNotAbsent(tx, window);
    }
    await assertRotationStillContainsDeployments(tx, current.id, nextStartTime, nextEndTime);
    const updated = await updateRotation(tx, current.id, parsed);
    await appendRotationUpdatedAudit(context.auditHelper, context.actorId, current, updated, tx);

    return updated;
  });
}

export async function deleteOnCallRotationMutation(
  context: Omit<RotationMutationContext, 'assignmentHelper'>,
  rotationId: string,
  actorOrganizationUnitId: string | null,
): Promise<{ id: string }> {
  return context.prisma.$transaction(async (tx) => {
    const existing = await tx.onCallRotation.findUnique({ where: { id: rotationId } });
    if (!existing) throw new NotFoundException('On-call rotation not found.');
    assertRotationOrganizationScope(
      context.user,
      actorOrganizationUnitId,
      existing.organizationUnitId,
      'delete',
    );
    await lockPersonWrites(tx, [existing.personId]);
    if (existing.startTime <= new Date()) throw rotationStarted();
    const deployment = await tx.onCallDeployment.findFirst({
      where: { rotationId },
      select: { id: true },
    });
    if (deployment) throw rotationStarted();

    await tx.onCallRotation.delete({ where: { id: rotationId } });
    await context.auditHelper.appendAudit(
      {
        actorId: context.actorId,
        action: 'ONCALL_ROTATION_DELETED',
        entityType: 'OnCallRotation',
        entityId: rotationId,
        before: {
          personId: existing.personId,
          organizationUnitId: existing.organizationUnitId,
          startTime: existing.startTime.toISOString(),
          endTime: existing.endTime.toISOString(),
        },
      },
      tx,
    );
    return { id: rotationId };
  });
}
