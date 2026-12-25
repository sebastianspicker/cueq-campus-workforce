/** Defines versioned leave-policy contracts and the current TV-L reference default. */
import { z } from 'zod';
import { PolicyRuleMetaSchema } from '../types.js';

/** `MM-DD` of a day that exists in every year, so that each year has its deadline. */
const MonthDaySchema = z
  .string()
  .regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use MM-DD, for example 03-31.')
  .refine(
    (value) => new Date(`2001-${value}T00:00:00Z`).toJSON()?.slice(5, 10) === value,
    'This day does not exist in every year.',
  );

/**
 * Leave/absence rules (TV-L §26).
 * - Default 30 days for 5-day week (TV-L)
 * - Pro-rata for part-time and mid-year entry/exit
 * - Carry-over with forfeiture deadline
 */
export const LeaveRuleSchema = PolicyRuleMetaSchema.extend({
  type: z.literal('LEAVE_RULE'),
  annualEntitlementDays: z.number().positive(),
  fullTimeWeeklyHours: z.number().positive(),
  workDaysPerWeek: z.number().int().positive(),
  proRataOnEntry: z.boolean(),
  proRataOnExit: z.boolean(),
  carryOver: z.object({
    enabled: z.boolean(),
    maxDays: z.number().nonnegative(),
    forfeitureDeadline: MonthDaySchema, // e.g. "03-31" = March 31st
  }),
});
export type LeaveRule = z.infer<typeof LeaveRuleSchema>;

export const DEFAULT_LEAVE_RULE: LeaveRule = {
  id: 'leave-tvl-default',
  name: 'TV-L §26 Annual Leave',
  description: '30 days annual leave for 5-day week, carry-over until March 31',
  version: 1,
  effectiveFrom: '2024-01-01',
  effectiveTo: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'system',
  type: 'LEAVE_RULE',
  annualEntitlementDays: 30,
  fullTimeWeeklyHours: 39.83,
  workDaysPerWeek: 5,
  proRataOnEntry: true,
  proRataOnExit: true,
  carryOver: {
    enabled: true,
    maxDays: 30,
    forfeitureDeadline: '03-31',
  },
};

/**
 * University-wide way to combine terms that differ within a year, used when no employment group
 * sets `termChanges`: calendar days per term, working days per week, rule of 1 January.
 */
export const DEFAULT_LEAVE_TERM_CHANGE_POLICY = {
  proration: 'CALENDAR_DAYS',
  partTimeBasis: 'WORKING_DAYS',
  rounding: 'TWO_DECIMALS_AT_TOTAL',
  carryOverPolicyAt: 'YEAR_START',
} as const;
