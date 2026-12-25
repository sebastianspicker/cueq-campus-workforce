import { CursorQuerySchema, CursorPageSchema } from './common.js';
/** Runtime contracts for absence requests, leave balances, adjustments, and calendar redaction. */
import { z } from 'zod';
import { DateSchema, DateTimeSchema, IdSchema, PositiveDecimalSchema } from './common.js';

export const AbsenceTypeSchema = z.enum([
  'ANNUAL_LEAVE',
  'SICK',
  'SPECIAL_LEAVE',
  'TRAINING',
  'TRAVEL',
  'COMP_TIME',
  'FLEX_DAY',
  'UNPAID',
  'PARENTAL',
]);
export type AbsenceType = z.infer<typeof AbsenceTypeSchema>;

export const AbsenceStatusSchema = z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED']);

export const CreateAbsenceSchema = z
  .object({
    personId: IdSchema,
    assignmentId: IdSchema.optional(),
    type: AbsenceTypeSchema,
    startDate: DateSchema,
    endDate: DateSchema,
    note: z.string().max(1000).optional(),
    /** Read by the approver; `note` stays private to the employee and HR. */
    approverReason: z.string().max(500).optional(),
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: 'End date must be on or after start date',
    path: ['endDate'],
  })
  .refine((data) => Date.parse(data.endDate) - Date.parse(data.startDate) <= 365 * 86_400_000, {
    message: 'An absence may span at most 366 days; record longer periods as several absences',
    path: ['endDate'],
  });
export type CreateAbsence = z.infer<typeof CreateAbsenceSchema>;

export const AbsenceSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  type: AbsenceTypeSchema,
  startDate: DateSchema,
  endDate: DateSchema,
  days: PositiveDecimalSchema,
  status: AbsenceStatusSchema,
  note: z.string().nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
  /** Set while an approver still decides whether days are taken back; only in one's own list. */
  changeRequestId: IdSchema.optional(),
});
export type Absence = z.infer<typeof AbsenceSchema>;

export const LeaveBalanceSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema,
  year: z.number().int(),
  asOfDate: DateSchema,
  entitlement: PositiveDecimalSchema,
  used: PositiveDecimalSchema,
  /** Approved days after the as-of date. */
  planned: PositiveDecimalSchema,
  requested: PositiveDecimalSchema,
  /** Entitlement, carry-over and adjustments less used and forfeited days. */
  remaining: z.number(),
  /** `remaining` less planned and requested days. */
  available: z.number(),
  /** Negative when the year before was overdrawn. */
  carriedOver: z.number(),
  carriedOverUsed: PositiveDecimalSchema,
  /** Carry-over that no leave has used by the as-of date. */
  carriedOverRemaining: PositiveDecimalSchema,
  /** Last day on which leave from the carry-over may start; what is left then expires. */
  carryOverDeadline: DateSchema,
  forfeited: PositiveDecimalSchema,
  adjustments: z.number(),
  /** Neither an opening balance nor a start date: earlier years are unknown. */
  openingBalanceMissing: z.boolean(),
});
export type LeaveBalance = z.infer<typeof LeaveBalanceSchema>;

export const LeaveAdjustmentSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  year: z.number().int(),
  deltaDays: z.number(),
  reason: z.string(),
  createdAt: DateTimeSchema,
});
export type LeaveAdjustment = z.infer<typeof LeaveAdjustmentSchema>;

export const CreateLeaveAdjustmentSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema.optional(),
  year: z.number().int().min(1970).max(2200),
  /** The column keeps two decimals. */
  deltaDays: z
    .number()
    .min(-366)
    .max(366)
    .multipleOf(0.01)
    .refine((days) => days !== 0, 'Enter the number of days to add or take away.'),
  reason: z.string().trim().min(1).max(1000),
});
export type CreateLeaveAdjustment = z.infer<typeof CreateLeaveAdjustmentSchema>;

export const LeaveAdjustmentQuerySchema = z.object({
  personId: IdSchema.optional(),
  assignmentId: IdSchema.optional(),
  year: z.coerce.number().int().min(1970).max(2200).optional(),
});

export const TeamCalendarQuerySchema = z.object({
  start: DateSchema.optional(),
  end: DateSchema.optional(),
});

/** Team calendar entry with role-based redaction semantics */
export const TeamCalendarEntrySchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  personName: z.string(),
  startDate: DateSchema,
  endDate: DateSchema,
  status: AbsenceStatusSchema,
  visibilityStatus: z.literal('ABSENT'),
  type: AbsenceTypeSchema.optional(),
  note: z.string().nullable().optional(),
});
export type TeamCalendarEntry = z.infer<typeof TeamCalendarEntrySchema>;

export const AbsencePageSchema = CursorPageSchema(AbsenceSchema);
export const AbsenceQuerySchema = CursorQuerySchema.extend({
  assignmentId: IdSchema.optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  status: AbsenceStatusSchema.optional(),
}).refine((value) => !value.from || !value.to || value.from <= value.to, {
  message: 'Invalid date range',
});

/** Another person's absences, for HR. */
export const PersonAbsenceQuerySchema = AbsenceQuerySchema.safeExtend({ personId: IdSchema });

/** Takes days out of an absence: without `to` it ends the day before `from`. */
export const RemoveAbsenceDaysSchema = z
  .object({
    from: DateSchema,
    to: DateSchema.optional(),
    reason: z.string().max(1000).optional(),
  })
  .refine((data) => !data.to || data.from <= data.to, {
    message: 'to must be on or after from',
    path: ['to'],
  });

/** `requestPayload` of a LEAVE_REQUEST that asks to take back days of an approved absence. */
export const AbsenceChangeRequestPayloadSchema = z.object({
  cancellation: z.literal(true),
  removeFrom: DateSchema,
  removeTo: DateSchema,
});

export const LeaveBalanceQuerySchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema.optional(),
  year: z.coerce.number().int().min(1970).max(2200).optional(),
  asOfDate: DateSchema.optional(),
});

export const LeavePreviewQuerySchema = z
  .object({
    personId: IdSchema.optional(),
    assignmentId: IdSchema.optional(),
    startDate: DateSchema,
    endDate: DateSchema,
  })
  .refine((data) => data.startDate <= data.endDate, {
    message: 'End date must be on or after start date',
    path: ['endDate'],
  })
  .refine((data) => Date.parse(data.endDate) - Date.parse(data.startDate) <= 365 * 86_400_000, {
    message: 'A preview may span at most 366 days',
    path: ['endDate'],
  });

export const LeavePreviewSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema,
  startDate: DateSchema,
  endDate: DateSchema,
  days: PositiveDecimalSchema,
  years: z.array(
    z.object({
      year: z.number().int(),
      days: PositiveDecimalSchema,
      available: z.number(),
      availableAfter: z.number(),
    }),
  ),
});

const PlannedRangeSchema = z.object({
  organizationUnitId: IdSchema,
  organizationUnitName: z.string(),
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
});
/** Shifts and on-call duty already planned during an absence. */
/** The viewer's appointment whose team calendar is open. */
export const PlanningConflictsQuerySchema = z.object({ assignmentId: IdSchema.optional() });

export const PlanningConflictsSchema = z.object({
  personId: IdSchema,
  firstName: z.string(),
  lastName: z.string(),
  /** Whether the viewer's team calendar shows the unit of this absence. */
  unitCalendarVisible: z.boolean(),
  shifts: z.array(
    PlannedRangeSchema.extend({ shiftId: IdSchema, rosterId: IdSchema, shiftType: z.string() }),
  ),
  onCallRotations: z.array(PlannedRangeSchema.extend({ rotationId: IdSchema })),
});
export type PlanningConflicts = z.infer<typeof PlanningConflictsSchema>;
