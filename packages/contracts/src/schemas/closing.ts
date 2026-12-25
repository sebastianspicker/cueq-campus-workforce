/** Runtime contracts for monthly-closing lifecycle, checklist, correction, and export data. */
import { z } from 'zod';
import { AbsenceStatusSchema, AbsenceTypeSchema } from './absence.js';
import {
  DateSchema,
  DateTimeSchema,
  IdSchema,
  validateBookingDuration,
  validateOptionalDateTimeRange,
} from './common.js';

export const ClosingStatusSchema = z.enum(['OPEN', 'REVIEW', 'APPROVED', 'EXPORTED']);

export const ClosingLockSourceSchema = z.enum([
  'AUTO_CUTOFF',
  'MANUAL_REVIEW_START',
  'HR_CORRECTION',
]);

export const ClosingPeriodMonthQuerySchema = z
  .object({
    from: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
    organizationUnitId: IdSchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.from && input.to && input.from > input.to) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'to must be on or after from',
        path: ['to'],
      });
    }
  });

export const CreateClosingPeriodSchema = z
  .object({
    month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
    organizationUnitId: IdSchema.optional(),
  })
  .strict();

export const ClosingBookingCorrectionSchema = z
  .object({
    workflowId: IdSchema,
    personId: IdSchema,
    assignmentId: IdSchema.optional(),
    /** Changes this booking instead of adding one; with `cancel` it is removed. */
    bookingId: IdSchema.optional(),
    cancel: z.boolean().optional(),
    timeTypeId: IdSchema.optional(),
    startTime: DateTimeSchema.optional(),
    endTime: DateTimeSchema.optional(),
    reason: z.string().min(10).max(1000),
    note: z.string().max(1000).optional(),
  })
  .superRefine((input, ctx) => {
    const demand = (field: 'bookingId' | 'timeTypeId' | 'startTime' | 'endTime') => {
      if (!input[field]) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required', path: [field] });
      }
    };
    if (input.cancel) demand('bookingId');
    else {
      demand('startTime');
      demand('endTime');
    }
    if (!input.bookingId) demand('timeTypeId');
    validateOptionalDateTimeRange(input, ctx, 'endTime must be after startTime');
    validateBookingDuration(input, ctx);
  });

export const ClosingExportRunSchema = z.object({
  id: IdSchema,
  format: z.string(),
  recordCount: z.number().int().nonnegative(),
  checksum: z.string(),
  exportedAt: DateTimeSchema,
});

/** `revision` numbers the files of a period; `isCurrent` marks those valid for payroll now. */
export const ClosingPeriodExportRunSchema = ClosingExportRunSchema.extend({
  revision: z.number().int().positive(),
  isCurrent: z.boolean(),
});

/** A post-close correction request of the current round. */
export const ClosingCorrectionRequestSchema = z.object({
  id: IdSchema,
  status: z.string(),
  reason: z.string().nullable(),
  requesterId: IdSchema,
  requesterName: z.string(),
  createdAt: DateTimeSchema,
});

export const ClosingPeriodSchema = z.object({
  id: IdSchema,
  organizationUnitId: IdSchema.nullable(),
  /** Null for a period over the whole university. */
  organizationUnitName: z.string().nullable(),
  periodStart: DateTimeSchema,
  periodEnd: DateTimeSchema,
  status: ClosingStatusSchema,
  exportRuns: z.array(ClosingPeriodExportRunSchema),
  corrections: z.array(ClosingCorrectionRequestSchema),
  /** Whether an ADMIN may start the review of an open period before the cut-off. */
  earlyStartAllowed: z.boolean(),
  leadApprovedByName: z.string().nullable(),
  hrApprovedByName: z.string().nullable(),
  leadApprovedAt: DateTimeSchema.nullable().optional(),
  leadApprovedById: IdSchema.nullable().optional(),
  leadApprovalOverrideReason: z.string().nullable().optional(),
  reopenedAt: DateTimeSchema.nullable().optional(),
  hrApprovedAt: DateTimeSchema.nullable().optional(),
  hrApprovedById: IdSchema.nullable().optional(),
  lockedAt: DateTimeSchema.nullable().optional(),
  lockSource: ClosingLockSourceSchema.nullable().optional(),
});
export type ClosingPeriod = z.infer<typeof ClosingPeriodSchema>;
export const ClosingPeriodListSchema = z.array(ClosingPeriodSchema);
/** Answer to creating or withdrawing a period; the list says the rest. */
export const ClosingPeriodReferenceSchema = z.object({ id: IdSchema });
export const ClosingPeriodMutationResponseSchema = ClosingPeriodSchema.omit({
  organizationUnitName: true,
  exportRuns: true,
  corrections: true,
  earlyStartAllowed: true,
  leadApprovedByName: true,
  hrApprovedByName: true,
});

/** Exported periods and their files, for payroll. */
export const ClosingExportListSchema = z.array(
  z
    .object({
      closingPeriodId: IdSchema,
      organizationUnitId: IdSchema.nullable(),
      organizationUnitName: z.string().nullable(),
      periodStart: DateTimeSchema,
      periodEnd: DateTimeSchema,
      exportRuns: z.array(ClosingPeriodExportRunSchema),
    })
    .strict(),
);

export const ClosingChecklistFindingSchema = z.object({
  reason: z.string(),
  message: z.string(),
  personId: z.string().optional(),
  personName: z.string().optional(),
  assignmentId: z.string().optional(),
  bookingId: z.string().optional(),
  workflowId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  day: z.string().optional(),
});
export const ClosingChecklistFindingPageSchema = z.object({
  items: z.array(ClosingChecklistFindingSchema),
  nextCursor: z.string().nullable(),
});
export const ClosingChecklistItemSchema = z.object({
  code: z.string(),
  label: z.string(),
  severity: z.string(),
  status: z.string(),
  count: z.number().int().nonnegative(),
  details: z.string(),
  findings: z.array(ClosingChecklistFindingSchema).optional(),
});
export const ClosingChecklistResponseSchema = z.object({
  closingPeriodId: IdSchema,
  status: z.string(),
  hasErrors: z.boolean(),
  items: z.array(ClosingChecklistItemSchema),
});
export type ClosingChecklistResponse = z.infer<typeof ClosingChecklistResponseSchema>;

/** Which run it was; the file itself is fetched through the export-run download. */
export const ClosingExportResponseSchema = z.object({
  runId: IdSchema,
  format: z.string(),
  checksum: z.string(),
  recordCount: z.number().int().nonnegative(),
});

export const ClosingBookingCorrectionResponseSchema = z.object({
  id: IdSchema,
  closingPeriodId: IdSchema,
  workflowId: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  timeTypeId: IdSchema,
  timeTypeCode: z.string(),
  timeTypeCategory: z.string(),
  startTime: DateTimeSchema,
  /** Null only for a cancelled booking that never had an end. */
  endTime: DateTimeSchema.nullable(),
  source: z.string(),
  note: z.string().nullable(),
  durationHours: z.number(),
  cancelled: z.boolean().optional(),
});

const ClosingRecordSchema = z.object({
  id: IdSchema,
  assignmentId: IdSchema,
  assignmentLabel: z.string(),
});
/** Everybody a closing covers. */
export const ClosingPeopleSchema = z.object({
  items: z.array(z.object({ id: IdSchema, firstName: z.string(), lastName: z.string() })),
});
/** What one person has in a closing month, to choose what to correct. */
export const ClosingPersonRecordsSchema = z.object({
  assignments: z.array(z.object({ id: IdSchema, label: z.string() })),
  bookings: z.array(
    ClosingRecordSchema.extend({
      timeTypeId: IdSchema,
      timeTypeName: z.string(),
      timeTypeNameEn: z.string().nullable(),
      startTime: DateTimeSchema,
      endTime: DateTimeSchema.nullable(),
    }),
  ),
  absences: z.array(
    ClosingRecordSchema.extend({
      type: AbsenceTypeSchema,
      status: AbsenceStatusSchema,
      startDate: DateSchema,
      endDate: DateSchema,
    }),
  ),
});
export type ClosingPersonRecords = z.infer<typeof ClosingPersonRecordsSchema>;

export const ClosingExportRequestSchema = z.object({
  format: z.enum(['CSV_V3', 'XML_V3', 'CSV_V2', 'XML_V2']).default('CSV_V3').optional(),
});

/** Why HR reopens a month or signs off instead of the team lead; required for the latter. */
export const ClosingReasonSchema = z
  .object({ reason: z.string().trim().min(10).max(1000).optional() })
  .strict();

/** Payload for creating a post-close correction workflow */
export const PostCloseCorrectionRequestSchema = z.object({
  reason: z.string().max(1000).optional(),
});

/** A correction of an absence after the closing: record a new one or take days out of one. */
export const ClosingAbsenceCorrectionSchema = z.object({
  workflowId: IdSchema,
  personId: IdSchema,
  reason: z.string().min(10).max(1000),
  change: z.discriminatedUnion('action', [
    z
      .object({
        action: z.literal('RECORD'),
        assignmentId: IdSchema.optional(),
        type: AbsenceTypeSchema,
        startDate: DateSchema,
        endDate: DateSchema,
        note: z.string().max(1000).optional(),
      })
      .refine((data) => data.startDate <= data.endDate, {
        message: 'End date must be on or after start date',
        path: ['endDate'],
      }),
    z.object({
      action: z.literal('REMOVE_DAYS'),
      absenceId: IdSchema,
      from: DateSchema,
      to: DateSchema.optional(),
    }),
  ]),
});
export type ClosingAbsenceCorrection = z.infer<typeof ClosingAbsenceCorrectionSchema>;
