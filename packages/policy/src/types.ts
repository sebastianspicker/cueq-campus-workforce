/** Shared metadata contract for reviewable, effective-dated policy rules. */
import { z } from 'zod';

/**
 * Base type for all policy rules: versioned with effective dates.
 */
export const PolicyRuleMetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  version: z.number().int().positive(),
  effectiveFrom: z.string().date(),
  effectiveTo: z.string().date().nullable(),
  createdAt: z.string().datetime(),
  createdBy: z.string(),
});
