import { CursorQuerySchema, CursorPageSchema } from './common.js';
/** Runtime contracts for booking creation, correction, and read responses across API and web. */
import { z } from 'zod';
import {
  DateTimeSchema,
  IdSchema,
  validateBookingDuration,
  validateOptionalDateTimeRange,
} from './common.js';
import { BookingSourceSchema, TimeTypeCategorySchema } from './time-type.js';

export const CreateBookingSchema = z
  .object({
    personId: IdSchema,
    assignmentId: IdSchema.optional(),
    timeTypeId: IdSchema,
    startTime: DateTimeSchema,
    endTime: DateTimeSchema.optional(),
    source: BookingSourceSchema,
    note: z.string().max(1000).optional(),
    shiftId: IdSchema.optional(),
  })
  .superRefine((input, ctx) => {
    validateOptionalDateTimeRange(input, ctx, 'endTime must be after startTime');
    validateBookingDuration(input, ctx);
  });
export type CreateBooking = z.infer<typeof CreateBookingSchema>;

const BookingCorrectionFieldsSchema = z.object({
  bookingId: IdSchema,
  assignmentId: IdSchema.optional(),
  startTime: DateTimeSchema.optional(),
  endTime: DateTimeSchema.optional(),
  timeTypeId: IdSchema.optional(),
});

function validateBookingCorrectionRange(
  input: { startTime?: string; endTime?: string },
  ctx: z.RefinementCtx,
) {
  validateOptionalDateTimeRange(input, ctx, 'endTime must be after startTime');
  validateBookingDuration(input, ctx);
}

export const BookingCorrectionSchema = BookingCorrectionFieldsSchema.extend({
  reason: z.string().trim().min(10, 'Correction reason must be at least 10 characters').max(1000),
}).superRefine(validateBookingCorrectionRange);

/** Correction payload as stored on the workflow; the reason lives on the workflow itself. */
export const BookingCorrectionPayloadSchema = BookingCorrectionFieldsSchema.extend({
  /** The booking as it was when the correction was asked for. */
  previous: z
    .object({
      startTime: DateTimeSchema,
      endTime: DateTimeSchema.nullable(),
      timeTypeId: IdSchema,
    })
    .optional(),
}).superRefine(validateBookingCorrectionRange);
export type BookingCorrectionPayload = z.infer<typeof BookingCorrectionPayloadSchema>;

/** A booking that was forgotten; it is written once the request is approved. */
const MissingBookingFieldsSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema,
  timeTypeId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
});
export const MissingBookingPayloadSchema = MissingBookingFieldsSchema.superRefine(
  validateBookingCorrectionRange,
);
export type MissingBookingPayload = z.infer<typeof MissingBookingPayloadSchema>;

/** Without a person the request is for the caller. */
export const MissingBookingSchema = MissingBookingFieldsSchema.partial({
  personId: true,
  assignmentId: true,
})
  .extend({ reason: z.string().trim().min(10).max(1000) })
  .superRefine(validateBookingCorrectionRange);

/** Both kinds of request behind the workflow type BOOKING_CORRECTION. */
export const BookingRequestPayloadSchema = z.union([
  BookingCorrectionPayloadSchema,
  MissingBookingPayloadSchema,
]);

export const BookingSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  timeTypeId: IdSchema,
  timeTypeCode: z.string(),
  timeTypeCategory: TimeTypeCategorySchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema.nullable(),
  source: BookingSourceSchema,
  note: z.string().nullable(),
  shiftId: IdSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export type Booking = z.infer<typeof BookingSchema>;

export const BookingPageSchema = CursorPageSchema(BookingSchema);
export const BookingQuerySchema = CursorQuerySchema.extend({
  assignmentId: IdSchema.optional(),
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
}).refine((value) => !value.from || !value.to || Date.parse(value.from) <= Date.parse(value.to), {
  message: 'Invalid date range',
});
