/** Defines surcharge windows and rates and their effective-dated policy contract. */
import { z } from 'zod';
import { PolicyRuleMetaSchema } from '../types.js';

export const SurchargeCategorySchema = z.enum([
  'NIGHT',
  'SATURDAY',
  'SUNDAY',
  'HOLIDAY',
  'DEC_24_31',
]);
export type SurchargeCategory = z.infer<typeof SurchargeCategorySchema>;

const LocalTimeSchema = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .refine(
    (value) => {
      const [hourRaw, minuteRaw] = value.split(':');
      const hour = Number(hourRaw);
      const minute = Number(minuteRaw);
      return (
        Number.isInteger(hour) &&
        Number.isInteger(minute) &&
        hour >= 0 &&
        hour <= 23 &&
        minute >= 0 &&
        minute <= 59
      );
    },
    { message: 'Must be a valid HH:MM local time' },
  );

const LocalWindowSchema = z.object({
  startLocalTime: LocalTimeSchema,
  endLocalTime: LocalTimeSchema,
});

/**
 * Surcharge rules (TV-L §8(1)).
 * - Night work is paid on top of the others
 * - Of Saturday, Sunday, holiday and 24/31 December only the highest applies
 * - The Saturday surcharge does not apply to shift work
 */
export const SurchargeRuleSchema = PolicyRuleMetaSchema.extend({
  type: z.literal('SURCHARGE_RULE'),
  overlapStrategy: z.literal('NIGHT_PLUS_HIGHEST'),
  timezoneDefault: z.string().min(1),
  nightWindow: LocalWindowSchema,
  saturdayWindow: LocalWindowSchema,
  /** On 24 and 31 December the surcharge starts at this time and lasts until midnight. */
  dec24And31StartLocalTime: LocalTimeSchema,
  categories: z.array(
    z.object({
      category: SurchargeCategorySchema,
      ratePercent: z.number().nonnegative(),
      priority: z.number().int().nonnegative(),
    }),
  ),
});
export type SurchargeRule = z.infer<typeof SurchargeRuleSchema>;

export const DEFAULT_SURCHARGE_RULE: SurchargeRule = {
  id: 'surcharge-tvl-default',
  name: 'TV-L §8 Surcharges',
  description:
    'Night 20%, Saturday 20%, Sunday 25%, 24 and 31 December 35%, holiday 35% with time off in lieu',
  version: 2,
  effectiveFrom: '2024-01-01',
  effectiveTo: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  createdBy: 'system',
  type: 'SURCHARGE_RULE',
  overlapStrategy: 'NIGHT_PLUS_HIGHEST',
  timezoneDefault: 'Europe/Berlin',
  nightWindow: {
    startLocalTime: '21:00',
    endLocalTime: '06:00',
  },
  saturdayWindow: {
    startLocalTime: '13:00',
    endLocalTime: '21:00',
  },
  dec24And31StartLocalTime: '06:00',
  categories: [
    { category: 'NIGHT', ratePercent: 20, priority: 100 },
    { category: 'SATURDAY', ratePercent: 20, priority: 200 },
    { category: 'SUNDAY', ratePercent: 25, priority: 300 },
    { category: 'DEC_24_31', ratePercent: 35, priority: 400 },
    { category: 'HOLIDAY', ratePercent: 35, priority: 500 },
  ],
};
