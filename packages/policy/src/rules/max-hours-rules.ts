/** Defines versioned maximum-hours policy contracts and the current ArbZG reference default. */
import { z } from 'zod';
import { PolicyRuleMetaSchema } from '../types.js';

/**
 * Maximum working hours rules (ArbZG §3).
 * - Max 8h/day (extendable to 10h with compensation)
 * - Max 60h in a single week, 48h/week averaged over the reference period
 */
export const MaxHoursRuleSchema = PolicyRuleMetaSchema.extend({
  type: z.literal('MAX_HOURS_RULE'),
  maxDailyHours: z.number().positive(),
  maxDailyHoursExtended: z.number().positive(),
  /** Average over the reference period; a single week above it needs compensation. */
  maxWeeklyHours: z.number().positive(),
  /** Never allowed in a single week. */
  maxWeeklyHoursExtended: z.number().positive(),
  averagingWeeks: z.number().int().positive(),
});
export type MaxHoursRule = z.infer<typeof MaxHoursRuleSchema>;

export const DEFAULT_MAX_HOURS_RULE: MaxHoursRule = {
  id: 'maxhours-arbzg-default',
  name: 'ArbZG §3 Maximum Working Hours',
  description: 'Max 8h/day (10h extended), 60h in one week, 48h/week averaged over 24 weeks',
  version: 1,
  effectiveFrom: '2024-01-01',
  effectiveTo: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'system',
  type: 'MAX_HOURS_RULE',
  maxDailyHours: 8,
  maxDailyHoursExtended: 10,
  maxWeeklyHours: 48,
  maxWeeklyHoursExtended: 60,
  averagingWeeks: 24,
};
