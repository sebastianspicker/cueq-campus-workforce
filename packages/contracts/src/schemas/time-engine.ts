/** Runtime contracts for time-rule evaluation inputs, policies, totals, and outcomes. */
import { z } from 'zod';
import { DateSchema, DateTimeSchema, isDateTimeInstantBefore } from './common.js';

const TimeZoneSchema = z.string().refine(
  (value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Must be a valid IANA timezone' },
);

export const TimeRuleIntervalTypeSchema = z.enum(['WORK', 'PAUSE', 'DEPLOYMENT']);

export const TimeRuleIntervalSchema = z
  .object({
    start: DateTimeSchema,
    end: DateTimeSchema,
    type: TimeRuleIntervalTypeSchema,
  })
  .refine((value) => isDateTimeInstantBefore(value.start, value.end), {
    message: 'start must be before end',
    path: ['end'],
  });

// The domain package holds the same budget for its other callers.
const MAX_TIME_RULE_INTERVALS = 1_000;
const MAX_TIME_RULE_EVALUATION_MINUTES = 45 * 24 * 60;

export const TimeRuleEvaluationRequestSchema = z
  .object({
    /** A label; it becomes part of an audit object id. */
    week: z.string().max(64),
    targetHours: z.number(),
    timezone: TimeZoneSchema.optional(),
    holidayDates: z.array(DateSchema).optional(),
    /** Rotating or alternating shifts carry no Saturday surcharge. */
    shiftWork: z.boolean().optional(),
    intervals: z.array(TimeRuleIntervalSchema).min(1).max(MAX_TIME_RULE_INTERVALS),
  })
  .superRefine((input, ctx) => {
    const totalMinutes = input.intervals.reduce(
      (sum, interval) => sum + (Date.parse(interval.end) - Date.parse(interval.start)) / 60_000,
      0,
    );
    if (totalMinutes > MAX_TIME_RULE_EVALUATION_MINUTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Total interval duration must not exceed ${MAX_TIME_RULE_EVALUATION_MINUTES} minutes`,
        path: ['intervals'],
      });
    }
  });
export type TimeRuleEvaluationRequest = z.infer<typeof TimeRuleEvaluationRequestSchema>;

export const RuleViolationSchema = z.object({
  code: z.string(),
  severity: z.enum(['ERROR', 'WARNING', 'INFO']),
  message: z.string(),
  ruleId: z.string().optional(),
  ruleName: z.string().optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

export const DomainWarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  context: z.record(z.string(), z.unknown()).optional(),
});

export const SurchargeMinutesLineSchema = z.object({
  category: z.enum(['NIGHT', 'SATURDAY', 'SUNDAY', 'HOLIDAY', 'DEC_24_31']),
  ratePercent: z.number().nonnegative(),
  minutes: z.number().int().nonnegative(),
});

export const TimeRuleEvaluationResponseSchema = z.object({
  actualHours: z.number(),
  deltaHours: z.number(),
  violations: z.array(RuleViolationSchema),
  warnings: z.array(DomainWarningSchema),
  surchargeMinutes: z.array(SurchargeMinutesLineSchema),
});
export type TimeRuleEvaluationResponse = z.infer<typeof TimeRuleEvaluationResponseSchema>;
