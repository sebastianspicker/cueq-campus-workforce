/** Common identifiers, dates, pagination, success, and error contracts shared across layers. */
import { z } from 'zod';

/** The length limit keeps arbitrary text out of queries; `cuid()` alone accepts any length. */
export const IdSchema = z.string().cuid().max(64);

export const DateTimeSchema = z.string().datetime();

/**
 * Compares validated ISO 8601 datetime strings by their instant, not their
 * textual representation. ISO fractions are variable-width, so lexical order
 * is not a safe ordering relation (for example, `...:00Z` sorts after
 * `...:00.001Z`).
 */
export const compareDateTimeInstants = (left: string, right: string): number =>
  Date.parse(left) - Date.parse(right);

export const isDateTimeInstantBefore = (left: string, right: string): boolean =>
  compareDateTimeInstants(left, right) < 0;

export const isDateTimeInstantOnOrBefore = (left: string, right: string): boolean =>
  compareDateTimeInstants(left, right) <= 0;

/** Maximum elapsed time accepted for one persisted booking-like work interval. */
export const MAX_BOOKING_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export const isBookingDurationAllowed = (start: string | Date, end: string | Date): boolean =>
  new Date(end).getTime() - new Date(start).getTime() <= MAX_BOOKING_DURATION_MS;

export function validateBookingDuration(
  input: { startTime?: string; endTime?: string },
  ctx: z.RefinementCtx,
): void {
  if (
    input.startTime &&
    input.endTime &&
    !isBookingDurationAllowed(input.startTime, input.endTime)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Booking duration must not exceed 7 days',
      path: ['endTime'],
    });
  }
}

export function validateOptionalDateTimeRange(
  input: { startTime?: string; endTime?: string },
  ctx: z.RefinementCtx,
  message: string,
): void {
  if (
    input.startTime &&
    input.endTime &&
    !isDateTimeInstantBefore(input.startTime, input.endTime)
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['endTime'] });
  }
}

export function validateOptionalDateTimeQueryRange(
  input: { from?: string; to?: string },
  ctx: z.RefinementCtx,
  message: string,
): void {
  if (input.from && input.to && !isDateTimeInstantOnOrBefore(input.from, input.to)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ['to'] });
  }
}

export const DateSchema = z.string().date();

const DAY_MS = 86_400_000;

/** Reports read whole tables for their range, so they accept at most one (leap) year. */
export function validateReportDateRange(
  { from, to }: { from: string; to: string },
  ctx: z.RefinementCtx,
): void {
  if (to < from) {
    ctx.addIssue({ code: 'custom', message: 'to must be on or after from', path: ['to'] });
  } else if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= 366) {
    ctx.addIssue({
      code: 'custom',
      message: 'Choose a range of at most 366 days.',
      path: ['to'],
    });
  }
}

/** Free day windows would let the difference between two reports expose a single person. */
export function validateWholeMonths(
  { from, to }: { from: string; to: string },
  ctx: z.RefinementCtx,
): void {
  const dayAfter = new Date(Date.parse(to) + DAY_MS).toISOString();
  if (to < from || !from.endsWith('-01') || !dayAfter.startsWith('-01T', 7)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'Choose whole calendar months: from is the first day of a month and to the last day of the same or a later month.',
      path: ['from'],
    });
  }
}

export const PositiveDecimalSchema = z.number().nonnegative();

/**
 * Sanitized subset retained at the browser boundary for structured API errors.
 * Unknown response fields are deliberately stripped so arbitrary server bodies
 * are never kept in client error objects.
 */
export const SafeApiErrorPayloadSchema = z.object({
  statusCode: z.number().int().optional(),
  error: z.string().max(200).optional(),
  code: z.string().max(200).optional(),
  message: z.string().max(2000),
  correlationId: z.string().max(200).optional(),
  periodEnd: DateTimeSchema.optional(),
  retryable: z.boolean().optional(),
  /** Which fields of the request were refused. */
  issues: z
    .array(z.object({ path: z.string().max(200), message: z.string().max(500) }))
    .max(100)
    .optional()
    .catch(undefined),
  /** Records that stand in the way, for screens that can name them. */
  conflicts: z
    .array(
      z.object({
        kind: z.string().max(60),
        id: z.string().max(200),
        from: z.string().max(40),
        to: z.string().max(40).nullable(),
      }),
    )
    .max(300)
    .optional()
    .catch(undefined),
  /** The records of an import batch that stand in the way, by the source's record id. */
  recordConflicts: z
    .array(
      z.object({
        externalRecordId: z.string().max(200),
        code: z.string().max(60),
        currentRevision: z.string().max(200).nullable(),
        message: z.string().max(500),
      }),
    )
    .max(500)
    .optional()
    .catch(undefined),
});
export type SafeApiErrorPayload = z.infer<typeof SafeApiErrorPayloadSchema>;

export const UserIdentitySchema = z.object({
  id: IdSchema,
});

export const CursorQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(1000).optional(),
});

export function CursorPageSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}
