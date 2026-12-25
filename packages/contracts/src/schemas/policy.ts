/** Runtime contracts for policy bundles, history, and administrative updates. */
import { z } from 'zod';
import { DateTimeSchema } from './common.js';

export const PolicyRuleTypeSchema = z.enum([
  'BREAK_RULE',
  'REST_RULE',
  'MAX_HOURS_RULE',
  'LEAVE_RULE',
  'SURCHARGE_RULE',
]);

export const PolicyCatalogEntrySchema = z.object({
  id: z.string(),
  type: PolicyRuleTypeSchema,
  name: z.string(),
  description: z.string(),
  version: z.number().int().positive(),
  effectiveFrom: z.string().date(),
  effectiveTo: z.string().date().nullable(),
  createdAt: z.string().datetime(),
  createdBy: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export const PolicyBundleQuerySchema = z.object({
  asOf: z.string().date().optional(),
});

export const PolicyBundleSchema = z.object({
  asOf: z.string().date(),
  policies: z.array(PolicyCatalogEntrySchema),
  /** Says why `policies` is empty. */
  notice: z.string().optional(),
});

export const PolicyHistoryQuerySchema = z.object({
  type: PolicyRuleTypeSchema.optional(),
});

export const PolicyHistorySchema = z.object({
  total: z.number().int().nonnegative(),
  entries: z.array(PolicyCatalogEntrySchema),
});

/** Limits stricter than or equal to these need no exception. */
export const REGULAR_DAILY_MAX_MINUTES = 600;
export const REGULAR_MIN_REST_MINUTES = 660;

export const TimeThresholdsUpsertSchema = z
  .object({
    dailyMaxMinutes: z.number().int().min(480).max(720),
    minRestMinutes: z.number().int().min(540).max(1440),
    /** First month the limits apply to; the current month when left out. */
    effectiveFrom: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'effectiveFrom must be a month such as 2026-07')
      .optional(),
    /** The version the change was based on; null when none existed. Refused if it is outdated. */
    expectedVersionId: z.string().nullable().optional(),
    /** The law or collective agreement that allows limits below the regular protection. */
    exceptionBasis: z.string().trim().min(10).max(1000).optional(),
  })
  .superRefine((input, ctx) => {
    if (
      !input.exceptionBasis &&
      (input.dailyMaxMinutes > REGULAR_DAILY_MAX_MINUTES ||
        input.minRestMinutes < REGULAR_MIN_REST_MINUTES)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'More than 10 hours a day or less than 11 hours of rest needs the legal basis in exceptionBasis.',
        path: ['exceptionBasis'],
      });
    }
  });
export type TimeThresholdsUpsert = z.infer<typeof TimeThresholdsUpsertSchema>;

export const TimeThresholdVersionSchema = z.object({
  id: z.string(),
  dailyMaxMinutes: z.number().int(),
  minRestMinutes: z.number().int(),
  activeFrom: DateTimeSchema,
  activeTo: DateTimeSchema.nullable(),
});

export const TimeThresholdsResultSchema = z.object({
  dailyMaxMinutes: z.number().int(),
  minRestMinutes: z.number().int(),
  /** The latest change, for `expectedVersionId`; null while the defaults apply. */
  latestVersionId: z.string().nullable(),
  /** Every version that applied or will apply, newest first. */
  versions: z.array(TimeThresholdVersionSchema),
});
export type TimeThresholdsResult = z.infer<typeof TimeThresholdsResultSchema>;
