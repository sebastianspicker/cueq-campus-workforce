/** The caller's own working week: what was booked, what was due and what is still missing. */
import { z } from 'zod';
import { AbsenceStatusSchema, AbsenceTypeSchema } from './absence.js';
import { BookingSchema } from './booking.js';
import { DateSchema, DateTimeSchema, IdSchema } from './common.js';
import { AssignmentContextSchema } from './employment.js';

export const WeekQuerySchema = AssignmentContextSchema.extend({
  /** Any day of the week to show; defaults to today in Berlin. */
  date: DateSchema.optional(),
});

export const WeekDaySchema = z.object({
  date: DateSchema,
  dayStart: DateTimeSchema,
  dayEnd: DateTimeSchema,
  /** False before the first and after the last day of the appointment. */
  employed: z.boolean(),
  holiday: z.boolean(),
  targetHours: z.number(),
  workedMilliseconds: z.number().nonnegative(),
  /** Every booking that touches this day; the client clips it to the day. */
  bookings: z.array(BookingSchema),
  absence: z
    .object({
      id: IdSchema,
      type: AbsenceTypeSchema,
      status: AbsenceStatusSchema,
      /** Who has the open request. */
      waitingFor: z.string().nullable(),
    })
    .nullable(),
});

export const WeekPlanSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema,
  weekNumber: z.number().int(),
  now: DateTimeSchema,
  today: DateSchema,
  days: z.array(WeekDaySchema).length(7),
  /** The running booking; `endable` is false when it was forgotten and needs a correction. */
  running: BookingSchema.extend({ endable: z.boolean() }).nullable(),
  clockInTimeTypeId: IdSchema.nullable(),
  /** Sum of all calculated accounts up to and including `through`. */
  balance: z.object({ hours: z.number(), through: DateSchema }).nullable(),
});
export type WeekPlan = z.infer<typeof WeekPlanSchema>;
