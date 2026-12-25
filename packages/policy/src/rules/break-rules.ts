/** Defines versioned break-policy contracts and the current reference default. */
import { z } from 'zod';
import { PolicyRuleMetaSchema } from '../types.js';

/**
 * Break/pause enforcement rules (ArbZG §4).
 * - >6h worked → 30min break required
 * - >9h worked → 45min break required
 * - Only interruptions of 15 minutes or more count
 * - Nobody works more than 6h in a row without a break
 */
export const BreakRuleSchema = PolicyRuleMetaSchema.extend({
  type: z.literal('BREAK_RULE'),
  thresholds: z
    .array(
      z.object({
        workedHoursMin: z.number().positive(),
        requiredBreakMinutes: z.number().positive(),
      }),
    )
    .min(1),
  /** A shorter interruption is not a break and is not working time either. */
  minSegmentMinutes: z.number().positive(),
  /** Longest working time without a break. */
  maxRunHours: z.number().positive(),
});
export type BreakRule = z.infer<typeof BreakRuleSchema>;

// Default German labor law break rule (ArbZG §4)
export const DEFAULT_BREAK_RULE: BreakRule = {
  id: 'break-arbzg-default',
  name: 'ArbZG §4 Break Requirements',
  description: 'Standard German labor law break requirements',
  version: 1,
  effectiveFrom: '2024-01-01',
  effectiveTo: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'system',
  type: 'BREAK_RULE',
  thresholds: [
    { workedHoursMin: 6, requiredBreakMinutes: 30 },
    { workedHoursMin: 9, requiredBreakMinutes: 45 },
  ],
  minSegmentMinutes: 15,
  maxRunHours: 6,
};
