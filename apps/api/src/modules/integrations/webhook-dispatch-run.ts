import {
  RequeueOutboxEventsSchema,
  WebhookDispatchAcceptedSchema,
  WebhookDispatchJobSchema,
  type RequeueOutboxEventsResult,
} from '@cueq/contracts';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OutboxStatus, type Prisma } from '@cueq/database';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import type { PersonHelper } from '../people/public.js';
import { webhookDispatchSettings } from './webhook-dispatch-settings.js';

function assertAdministrator(user: AuthenticatedIdentity) {
  if (user.role !== 'ADMIN')
    throw new ForbiddenException('Only administrators can dispatch webhooks.');
}

type DispatchDependencies = { prisma: PrismaService; auditHelper: AuditHelper };

/** An administrator starts one finite batch, even an empty one. */
export async function dispatchWebhooks(
  dependencies: DispatchDependencies & { personHelper: PersonHelper },
  user: AuthenticatedIdentity,
) {
  assertAdministrator(user);
  const actor = await dependencies.personHelper.personForUser(user);
  const job = await startDispatchJob(dependencies, actor.id, true);
  return WebhookDispatchAcceptedSchema.parse(job);
}

/**
 * The scheduled counterpart; without due events it leaves no job and no audit entry. It also waits
 * until the newest job is `pauseMs` old, whichever process or person started that one.
 */
export function dispatchDueWebhooks(dependencies: DispatchDependencies, pauseMs = 0) {
  return startDispatchJob(dependencies, 'system:webhook-dispatch', false, pauseMs);
}

async function startedWithin(tx: Prisma.TransactionClient, ms: number) {
  if (ms <= 0) return false;
  const newest = await tx.webhookDispatchJob.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  return newest !== null && Date.now() - newest.createdAt.getTime() < ms;
}

/** One job at a time across all API processes: later callers get the active one. */
async function startDispatchJob(
  { prisma, auditHelper }: DispatchDependencies,
  actorId: string,
  allowEmpty: boolean,
  pauseMs = 0,
): Promise<{ jobId: string; status: string } | null> {
  const settings = webhookDispatchSettings();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1138425458)`;
    const active = await tx.webhookDispatchJob.findUnique({ where: { activeKey: 'dispatch' } });
    if (active) return { jobId: active.id, status: active.status };
    if (await startedWithin(tx, pauseMs)) return null;
    const events = await tx.domainEventOutbox.findMany({
      where: {
        status: { in: [OutboxStatus.PENDING, OutboxStatus.FAILED] },
        attempts: { lt: settings.maxAttempts },
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: settings.batchSize,
      select: { id: true },
    });
    if (events.length === 0 && !allowEmpty) return null;
    const job = await tx.webhookDispatchJob.create({
      data: {
        activeKey: 'dispatch',
        requestedById: actorId,
        total: events.length,
        settings,
        items: { create: events.map((event, position) => ({ eventId: event.id, position })) },
      },
    });
    await auditHelper.appendAudit(
      {
        actorId,
        action: 'WEBHOOK_DISPATCH_REQUESTED',
        entityType: 'WebhookDispatchJob',
        entityId: job.id,
        after: { total: job.total, settings },
      },
      tx,
    );
    return { jobId: job.id, status: job.status };
  });
}

/** Gives events that have used up their attempts a fresh start, for example after an outage. */
export async function requeueOutboxEvents(
  dependencies: DispatchDependencies & { personHelper: PersonHelper },
  user: AuthenticatedIdentity,
  payload: unknown,
): Promise<RequeueOutboxEventsResult> {
  assertAdministrator(user);
  const { eventIds } = parseRequest(RequeueOutboxEventsSchema, payload);
  const actor = await dependencies.personHelper.personForUser(user);
  const { maxAttempts } = webhookDispatchSettings();
  return dependencies.prisma.$transaction(async (tx) => {
    const { count } = await tx.domainEventOutbox.updateMany({
      where: {
        ...(eventIds ? { id: { in: eventIds } } : {}),
        status: OutboxStatus.FAILED,
        attempts: { gte: maxAttempts },
        // A later date is the lease of a delivery that is still running.
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
      },
      data: { status: OutboxStatus.PENDING, attempts: 0, nextAttemptAt: null },
    });
    await dependencies.auditHelper.appendAudit(
      {
        actorId: actor.id,
        action: 'WEBHOOK_EVENTS_REQUEUED',
        entityType: 'DomainEventOutbox',
        entityId: 'bulk',
        after: { requeued: count, ...(eventIds ? { eventIds } : {}) },
      },
      tx,
    );
    return { requeued: count };
  });
}

export async function getWebhookDispatchJob(
  prisma: PrismaService,
  user: AuthenticatedIdentity,
  id: string,
) {
  assertAdministrator(user);
  const job = await prisma.webhookDispatchJob.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      total: true,
      processed: true,
      delivered: true,
      failed: true,
      skipped: true,
      configurationFaults: true,
      createdAt: true,
      startedAt: true,
      completedAt: true,
      failureCode: true,
    },
  });
  if (!job) throw new NotFoundException('Dispatch job not found.');
  return WebhookDispatchJobSchema.parse({
    ...job,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
  });
}
