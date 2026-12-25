import type { PrismaService } from '../../persistence/prisma.service.js';
import type { decryptWebhookSigningSecret } from './webhooks/webhook-secret-envelope.js';
import type { postWebhook } from './webhooks/webhook-http-client.js';
import {
  webhookDispatchError,
  webhookEnvelope,
  webhookHeaders,
  WEBHOOK_RESPONSE_BODY_MAX_BYTES,
} from './webhook-dispatch-format.js';
import {
  failedWebhookDeliveryRecord,
  webhookDeliveryRecord,
  type DeliveryRecord,
} from './webhook-delivery.mapper.js';
import type { DispatchableOutboxEvent } from './webhook-dispatch-claim.js';

export type DeliveryEndpoint = { id: string; url: string; secretRef: string | null };

export type WebhookDeliveryResult = {
  claimUntil: Date;
  eventFailed: boolean;
  lastError: string | null;
  records: DeliveryRecord[];
};

/** A new endpoint receives what happens from its registration on, not the history before it. */
export function activeEndpointsForEvent(
  webhookEndpoint: Pick<PrismaService, 'webhookEndpoint'>['webhookEndpoint'],
  event: Pick<DispatchableOutboxEvent, 'eventType' | 'createdAt'>,
): Promise<DeliveryEndpoint[]> {
  return webhookEndpoint.findMany({
    where: {
      isActive: true,
      subscribedEvents: { has: event.eventType },
      createdAt: { lte: event.createdAt },
    },
    orderBy: { createdAt: 'asc' },
  });
}

/**
 * The endpoints that still need the event, and the number of this attempt. The number continues
 * the stored deliveries, because an event that was put back counts its own attempts from zero.
 */
export async function deliveryTargets(
  webhookDelivery: Pick<PrismaService, 'webhookDelivery'>['webhookDelivery'],
  eventId: string,
  endpoints: DeliveryEndpoint[],
): Promise<{ targets: DeliveryEndpoint[]; attempt: number }> {
  const deliveries = await webhookDelivery.findMany({
    where: { outboxEventId: eventId },
    select: { endpointId: true, status: true, attempt: true },
  });
  const delivered = new Set(
    deliveries.filter(({ status }) => status === 'SUCCESS').map(({ endpointId }) => endpointId),
  );
  return {
    targets: endpoints.filter((endpoint) => !delivered.has(endpoint.id)),
    attempt: Math.max(0, ...deliveries.map(({ attempt }) => attempt)) + 1,
  };
}

/** Leaves out endpoints whose secret cannot be read; only their own delivery fails. */
export function signingSecretsForTargets(
  endpoints: DeliveryEndpoint[],
  decrypt: typeof decryptWebhookSigningSecret,
): Map<string, string> {
  const signingSecrets = new Map<string, string>();
  for (const { id, secretRef } of endpoints) {
    if (!secretRef) continue;
    try {
      signingSecrets.set(id, decrypt(secretRef, id));
    } catch {
      // The missing entry becomes a failed delivery that names the configuration.
    }
  }
  return signingSecrets;
}

export async function deliverWebhookTargets(input: {
  event: DispatchableOutboxEvent;
  endpoints: DeliveryEndpoint[];
  attempt: number;
  signingSecrets: Map<string, string>;
  initialClaimUntil: Date;
  timeoutMs: number;
  configurationError: string;
  renewClaim: (currentLease: Date) => Promise<Date>;
  post: typeof postWebhook;
}): Promise<WebhookDeliveryResult> {
  const { event, endpoints, attempt, signingSecrets, timeoutMs, configurationError } = input;
  const { renewClaim, post } = input;
  const body = JSON.stringify(webhookEnvelope(event));
  let claimUntil = input.initialClaimUntil;
  const records: DeliveryRecord[] = [];
  let lastError: string | null = null;

  for (let offset = 0; offset < endpoints.length; offset += 8) {
    claimUntil = await renewClaim(claimUntil);
    const wave = await Promise.all(
      endpoints.slice(offset, offset + 8).map((endpoint) =>
        deliverWebhookTarget({
          event,
          endpoint,
          signingSecrets,
          body,
          attempt,
          timeoutMs,
          configurationError,
          post,
        }),
      ),
    );
    for (const record of wave) {
      records.push(record);
      if (record.status === 'FAILED') lastError = record.error ?? 'Webhook delivery failed';
    }
  }

  return { claimUntil, eventFailed: lastError !== null, lastError, records };
}

async function deliverWebhookTarget(input: {
  event: DispatchableOutboxEvent;
  endpoint: DeliveryEndpoint;
  signingSecrets: Map<string, string>;
  body: string;
  attempt: number;
  timeoutMs: number;
  configurationError: string;
  post: typeof postWebhook;
}): Promise<DeliveryRecord> {
  const { event, endpoint, signingSecrets, body, attempt, timeoutMs, configurationError, post } =
    input;
  try {
    const signingSecret = signingSecrets.get(endpoint.id);
    if (!signingSecret) throw new Error(configurationError);
    const response = await post({
      url: endpoint.url,
      headers: webhookHeaders(event.eventType, signingSecret, body),
      body,
      timeoutMs,
      maxResponseBytes: WEBHOOK_RESPONSE_BODY_MAX_BYTES,
    });
    return webhookDeliveryRecord(event.id, endpoint.id, attempt, response.status, response.body);
  } catch (error) {
    return failedWebhookDeliveryRecord(event.id, endpoint.id, attempt, webhookDispatchError(error));
  }
}
