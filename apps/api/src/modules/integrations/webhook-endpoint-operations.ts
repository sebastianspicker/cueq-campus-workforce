import { randomBytes } from 'node:crypto';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CreateWebhookEndpointSchema, UpdateWebhookEndpointSchema } from '@cueq/contracts';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { encryptWebhookSigningSecret } from './webhooks/webhook-secret-envelope.js';
import { assertWebhookTargetUrl } from './webhooks/webhook-url.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import { HR_LIKE_ROLES, type PersonHelper } from '../people/public.js';
import { createPersistedWebhookEndpoint } from './webhook-dispatch-endpoints.js';

type WebhookEndpointDependencies = {
  prisma: PrismaService;
  personHelper: PersonHelper;
  auditHelper: AuditHelper;
};

const ENDPOINT_FIELDS = {
  id: true,
  name: true,
  url: true,
  subscribedEvents: true,
  isActive: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} as const;

function assertAdministrator(user: AuthenticatedIdentity) {
  if (user.role !== 'ADMIN')
    throw new ForbiddenException('Only administrators can change webhook endpoints.');
}

export async function createWebhookEndpoint(
  dependencies: WebhookEndpointDependencies,
  user: AuthenticatedIdentity,
  payload: unknown,
) {
  if (!HR_LIKE_ROLES.has(user.role)) {
    throw new ForbiddenException('Only HR/Admin can configure webhooks.');
  }
  const actor = await dependencies.personHelper.personForUser(user);
  const parsed = parseRequest(CreateWebhookEndpointSchema, payload);
  const secret = randomBytes(32).toString('hex');
  const endpoint = await createPersistedWebhookEndpoint(
    { prisma: dependencies.prisma, auditHelper: dependencies.auditHelper },
    {
      name: parsed.name,
      url: assertWebhookTargetUrl(parsed.url).toString(),
      subscribedEvents: parsed.subscribedEvents,
    },
    actor.id,
    secret,
  );
  return {
    id: endpoint.id,
    name: endpoint.name,
    url: endpoint.url,
    subscribedEvents: endpoint.subscribedEvents,
    isActive: endpoint.isActive,
    createdById: endpoint.createdById,
    createdAt: endpoint.createdAt,
    updatedAt: endpoint.updatedAt,
    signingSecret: secret,
  };
}

export async function listWebhookEndpoints(
  prisma: Pick<PrismaService, 'webhookEndpoint'>,
  user: AuthenticatedIdentity,
) {
  if (!HR_LIKE_ROLES.has(user.role)) {
    throw new ForbiddenException('Only HR/Admin can read webhook endpoints.');
  }
  return prisma.webhookEndpoint.findMany({
    orderBy: { createdAt: 'desc' },
    select: ENDPOINT_FIELDS,
  });
}

export async function setWebhookEndpointActive(
  dependencies: WebhookEndpointDependencies,
  user: AuthenticatedIdentity,
  id: string,
  payload: unknown,
) {
  assertAdministrator(user);
  const { isActive } = parseRequest(UpdateWebhookEndpointSchema, payload);
  const actor = await dependencies.personHelper.personForUser(user);
  return dependencies.prisma.$transaction(async (tx) => {
    const before = await tx.webhookEndpoint.findUnique({ where: { id }, select: ENDPOINT_FIELDS });
    if (!before) throw new NotFoundException('Webhook endpoint not found.');
    if (before.isActive === isActive) return before;
    const endpoint = await tx.webhookEndpoint.update({
      where: { id },
      data: { isActive },
      select: ENDPOINT_FIELDS,
    });
    await dependencies.auditHelper.appendAudit(
      {
        actorId: actor.id,
        action: isActive ? 'WEBHOOK_ENDPOINT_ACTIVATED' : 'WEBHOOK_ENDPOINT_DEACTIVATED',
        entityType: 'WebhookEndpoint',
        entityId: id,
        before: { isActive: before.isActive },
        after: { url: endpoint.url, isActive },
      },
      tx,
    );
    return endpoint;
  });
}

/** Replaces the signing secret at once and returns the new one this single time. */
export async function rotateWebhookSecret(
  dependencies: WebhookEndpointDependencies,
  user: AuthenticatedIdentity,
  id: string,
) {
  assertAdministrator(user);
  const actor = await dependencies.personHelper.personForUser(user);
  const signingSecret = randomBytes(32).toString('hex');
  return dependencies.prisma.$transaction(async (tx) => {
    if (!(await tx.webhookEndpoint.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException('Webhook endpoint not found.');
    }
    const endpoint = await tx.webhookEndpoint.update({
      where: { id },
      data: { secretRef: encryptWebhookSigningSecret(signingSecret, id) },
      select: ENDPOINT_FIELDS,
    });
    await dependencies.auditHelper.appendAudit(
      {
        actorId: actor.id,
        action: 'WEBHOOK_SECRET_ROTATED',
        entityType: 'WebhookEndpoint',
        entityId: id,
        after: { url: endpoint.url },
      },
      tx,
    );
    return { ...endpoint, signingSecret };
  });
}
