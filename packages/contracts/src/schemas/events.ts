/** Versioned domain-event and outbox contracts used for reliable integration delivery. */
import { z } from 'zod';
import { DateTimeSchema, IdSchema } from './common.js';

export const DomainEventTypeSchema = z.enum([
  'booking.created',
  'booking.ended',
  'booking.updated',
  'closing.completed',
  'export.ready',
  'violation.detected',
]);
export type DomainEventType = z.infer<typeof DomainEventTypeSchema>;

export const OutboxStatusSchema = z.enum(['PENDING', 'FAILED', 'DELIVERED', 'SKIPPED']);

export const OutboxEventSchema = z.object({
  id: IdSchema,
  eventType: DomainEventTypeSchema,
  aggregateType: z.string(),
  aggregateId: IdSchema,
  payload: z.record(z.string(), z.unknown()),
  status: OutboxStatusSchema,
  attempts: z.number().int().nonnegative(),
  nextAttemptAt: DateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  processedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
  /** The newest failed delivery: which webhook did not take the event, and why. */
  lastFailure: z.object({ endpointName: z.string(), error: z.string().nullable() }).nullable(),
});

export const CreateWebhookEndpointSchema = z
  .object({
    name: z.string().min(1).max(200),
    url: z.string().url(),
    subscribedEvents: z.array(DomainEventTypeSchema).min(1),
  })
  .strict();

export const UpdateWebhookEndpointSchema = z.object({ isActive: z.boolean() }).strict();

export const WebhookEndpointSchema = z.object({
  id: IdSchema,
  name: z.string(),
  url: z.string().url(),
  subscribedEvents: z.array(DomainEventTypeSchema),
  isActive: z.boolean(),
  createdById: IdSchema,
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

/** The answer to registering an endpoint and to renewing its secret; shown this once. */
export const WebhookEndpointWithSecretSchema = WebhookEndpointSchema.extend({
  signingSecret: z.string(),
});

export const WebhookDeliveryStatusSchema = z.enum(['PENDING', 'SUCCESS', 'FAILED']);

export const WebhookDeliverySchema = z.object({
  id: IdSchema,
  outboxEventId: IdSchema,
  endpointId: IdSchema,
  attempt: z.number().int().positive(),
  status: WebhookDeliveryStatusSchema,
  httpStatus: z.number().int().nullable(),
  responseBody: z.string().nullable(),
  error: z.string().nullable(),
  deliveredAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});

export const OutboxQuerySchema = z.object({
  status: OutboxStatusSchema.optional(),
});

export const DeliveryQuerySchema = z.object({
  eventId: IdSchema.optional(),
});

/** Without ids every event that has used up its attempts is put back. */
export const RequeueOutboxEventsSchema = z
  .object({ eventIds: z.array(IdSchema).min(1).max(500).optional() })
  .strict();

export const RequeueOutboxEventsResultSchema = z.object({
  requeued: z.number().int().nonnegative(),
});
export type RequeueOutboxEventsResult = z.infer<typeof RequeueOutboxEventsResultSchema>;

export const WebhookDispatchAcceptedSchema = z.object({
  jobId: IdSchema,
  status: z.enum(['PENDING', 'RUNNING', 'SUCCEEDED']),
});
export const WebhookDispatchJobSchema = z.object({
  id: IdSchema,
  status: z.enum(['PENDING', 'RUNNING', 'SUCCEEDED']),
  total: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
  delivered: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  configurationFaults: z.number().int().nonnegative(),
  createdAt: DateTimeSchema,
  startedAt: DateTimeSchema.nullable(),
  completedAt: DateTimeSchema.nullable(),
  failureCode: z.enum(['WORKER_INTERRUPTED']).nullable(),
});
export type WebhookDispatchJob = z.infer<typeof WebhookDispatchJobSchema>;
