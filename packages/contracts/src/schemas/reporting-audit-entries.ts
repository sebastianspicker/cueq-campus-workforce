/** Filterable audit-entry browse query and response contracts. */
import { z } from 'zod';
import {
  CursorQuerySchema,
  CursorPageSchema,
  DateTimeSchema,
  validateOptionalDateTimeQueryRange,
} from './common.js';

export const AuditEntriesQuerySchema = CursorQuerySchema.extend({
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
  action: z.string().max(64).optional(),
  entityType: z.string().max(64).optional(),
  // Not every actor or object is a cuid: jobs, imports and composite actions write other keys.
  actorId: z.string().trim().min(1).max(200).optional(),
  entityId: z.string().trim().min(1).max(200).optional(),
}).superRefine((input, ctx) =>
  validateOptionalDateTimeQueryRange(input, ctx, 'to must be on or after from'),
);
export type AuditEntriesQuery = z.infer<typeof AuditEntriesQuerySchema>;

export const AuditEntryItemSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  actorId: z.string(),
  /** Null when the actor is not a person in this system. */
  actorName: z.string().nullable(),
  /** Written by a job; the actor is the person it ran for. */
  automatic: z.boolean(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  reason: z.string().nullable(),
  /** Names of the changed fields; never their values. */
  changedFields: z.array(z.string()),
  /** Old and new values, only for configuration without personal data. */
  values: z
    .object({
      before: z.record(z.string(), z.unknown()).nullable(),
      after: z.record(z.string(), z.unknown()).nullable(),
    })
    .nullable(),
});
export type AuditEntryItem = z.infer<typeof AuditEntryItemSchema>;

export const AuditEntriesResultSchema = CursorPageSchema(AuditEntryItemSchema);
export type AuditEntriesResult = z.infer<typeof AuditEntriesResultSchema>;
