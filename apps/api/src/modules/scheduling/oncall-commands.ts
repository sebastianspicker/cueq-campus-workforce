import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  CreateOnCallDeploymentSchema,
  CreateOnCallRotationSchema,
  RemoveOnCallDeploymentSchema,
  UpdateOnCallDeploymentSchema,
  UpdateOnCallRotationSchema,
} from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { InboxNotificationsPort } from '../../application/ports/inbox-notifications.port.js';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import type { TimeThresholdPolicyHelper } from '../policy/public.js';
import type { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { APPROVAL_ROLES, type AssignmentHelper, type PersonHelper } from '../people/public.js';
import { createOnCallDeployment } from './oncall-deployment.js';
import { deleteOnCallDeployment, updateOnCallDeployment } from './oncall-deployment-changes.js';
import {
  assertCanCreateOnCallRotationInOrganization,
  createOnCallRotationMutation,
  deleteOnCallRotationMutation,
  updateOnCallRotationMutation,
} from './oncall-rotation-mutations.js';

type OnCallCommandDependencies = {
  prisma: PrismaService;
  personHelper: PersonHelper;
  assignmentHelper: AssignmentHelper;
  auditHelper: AuditHelper;
  closingLockHelper: ClosingLockHelper;
  eventOutboxHelper: EventOutboxHelper;
  thresholds: TimeThresholdPolicyHelper;
  notifications: InboxNotificationsPort;
};

export async function createOnCallRotationCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  payload: unknown,
) {
  const actor = await dependencies.personHelper.personForUser(user);
  if (!APPROVAL_ROLES.has(user.role)) {
    throw new ForbiddenException('Only approval-capable roles can manage on-call rotations.');
  }
  const parsedPayload = parseRequest(CreateOnCallRotationSchema, payload);
  assertCanCreateOnCallRotationInOrganization(
    user,
    actor.organizationUnitId,
    parsedPayload.organizationUnitId,
  );
  const resolved = await dependencies.assignmentHelper.resolveInterval(
    parsedPayload.personId,
    new Date(parsedPayload.startTime),
    new Date(parsedPayload.endTime),
    parsedPayload.assignmentId,
    undefined,
    { termsAtStart: true },
  );
  if (resolved.organizationUnitId !== parsedPayload.organizationUnitId) {
    throw new BadRequestException(
      'On-call rotation organizationUnitId must match the effective appointment term.',
    );
  }
  return createOnCallRotationMutation(
    {
      prisma: dependencies.prisma,
      auditHelper: dependencies.auditHelper,
      user,
      actorId: actor.id,
      assignmentHelper: dependencies.assignmentHelper,
    },
    parsedPayload,
    resolved,
  );
}

export async function updateOnCallRotationCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  rotationId: string,
  payload: unknown,
) {
  const actor = await dependencies.personHelper.personForUser(user);
  if (!APPROVAL_ROLES.has(user.role)) {
    throw new ForbiddenException('Only approval-capable roles can update on-call rotations.');
  }
  const existing = await dependencies.prisma.onCallRotation.findUnique({
    where: { id: rotationId },
  });
  if (!existing) throw new NotFoundException('On-call rotation not found.');
  const parsed = parseRequest(UpdateOnCallRotationSchema, payload);
  if (parsed.assignmentId && parsed.assignmentId !== existing.assignmentId) {
    throw new BadRequestException('On-call rotation appointment cannot be changed.');
  }
  const resolved = await dependencies.assignmentHelper.resolveInterval(
    existing.personId,
    parsed.startTime ? new Date(parsed.startTime) : existing.startTime,
    parsed.endTime ? new Date(parsed.endTime) : existing.endTime,
    existing.assignmentId,
    undefined,
    { termsAtStart: true },
  );
  if (resolved.organizationUnitId !== existing.organizationUnitId) {
    throw new BadRequestException(
      'Updated rotation window must remain within its appointment organization unit.',
    );
  }
  return updateOnCallRotationMutation(
    {
      prisma: dependencies.prisma,
      auditHelper: dependencies.auditHelper,
      user,
      actorId: actor.id,
      assignmentHelper: dependencies.assignmentHelper,
    },
    rotationId,
    existing,
    actor.organizationUnitId,
    parsed,
    resolved,
  );
}

export async function createOnCallDeploymentCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  payload: unknown,
) {
  const context = await deploymentContext(dependencies, user);
  return createOnCallDeployment(context, parseRequest(CreateOnCallDeploymentSchema, payload));
}

async function deploymentContext(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
) {
  const actor = await dependencies.personHelper.personForUser(user);
  return { ...dependencies, user, actorId: actor.id, actorUnitId: actor.organizationUnitId };
}

export async function updateOnCallDeploymentCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  deploymentId: string,
  payload: unknown,
) {
  const context = await deploymentContext(dependencies, user);
  const parsed = parseRequest(UpdateOnCallDeploymentSchema, payload);
  return updateOnCallDeployment(context, deploymentId, parsed);
}

export async function deleteOnCallDeploymentCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  deploymentId: string,
  payload: unknown,
) {
  const context = await deploymentContext(dependencies, user);
  const { reason } = parseRequest(RemoveOnCallDeploymentSchema, payload);
  return deleteOnCallDeployment(context, deploymentId, reason);
}

export async function deleteOnCallRotationCommand(
  dependencies: OnCallCommandDependencies,
  user: AuthenticatedIdentity,
  rotationId: string,
) {
  const actor = await dependencies.personHelper.personForUser(user);
  if (!APPROVAL_ROLES.has(user.role)) {
    throw new ForbiddenException('Only approval-capable roles can remove on-call rotations.');
  }
  return deleteOnCallRotationMutation(
    {
      prisma: dependencies.prisma,
      auditHelper: dependencies.auditHelper,
      user,
      actorId: actor.id,
    },
    rotationId,
    actor.organizationUnitId,
  );
}
