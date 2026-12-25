/** Runtime contracts for configured time categories and booking-source metadata. */
import { z } from 'zod';
import { DateTimeSchema } from './common.js';

export const TimeTypeCategorySchema = z.enum([
  'WORK',
  'PAUSE',
  'ON_CALL',
  'DEPLOYMENT',
  'ERRAND',
  'HOME_OFFICE',
  'TRAINING',
  'TRAVEL',
]);
export type TimeTypeCategory = z.infer<typeof TimeTypeCategorySchema>;

/** Categories the API counts as working time; an API test compares them with the rule engine. */
export const WORKING_TIME_CATEGORIES: readonly TimeTypeCategory[] = [
  'WORK',
  'DEPLOYMENT',
  'HOME_OFFICE',
  'TRAINING',
  'ERRAND',
];

export const BookingSourceSchema = z.enum([
  'TERMINAL',
  'WEB',
  'MOBILE',
  'IMPORT',
  'MANUAL',
  'CORRECTION',
]);

export const TimeTypeSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  nameEn: z.string().nullable().optional(),
  category: TimeTypeCategorySchema,
  isActive: z.boolean(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export type TimeType = z.infer<typeof TimeTypeSchema>;

export const TimeTypeListSchema = z.array(TimeTypeSchema);

/** Code and category never change: bookings and imports rely on what they mean. */
export const CreateTimeTypeSchema = z
  .object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Use capital letters, digits and _.'),
    name: z.string().trim().min(1).max(100),
    nameEn: z.string().trim().min(1).max(100).optional(),
    category: TimeTypeCategorySchema,
  })
  .strict();
export const UpdateTimeTypeSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    nameEn: z.string().trim().min(1).max(100).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export const TimeTypeListQuerySchema = z.object({
  includeInactive: z.enum(['true', 'false']).optional(),
});
