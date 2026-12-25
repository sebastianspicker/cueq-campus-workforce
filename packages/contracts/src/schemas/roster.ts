/** Runtime contracts for rosters, shifts, assignments, swaps, and coverage comparisons. */
import { z } from 'zod';
import {
  CursorPageSchema,
  CursorQuerySchema,
  DateTimeSchema,
  IdSchema,
  isDateTimeInstantBefore,
  validateOptionalDateTimeRange,
} from './common.js';

export const RosterStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'CLOSED']);

/** A roster covers at most a quarter; a mistyped year would block the unit's planning. */
export const MAX_ROSTER_PERIOD_MS = 93 * 86_400_000;
/** No single shift is longer than a day. */
export const MAX_SHIFT_DURATION_MS = 86_400_000;

const isAtMost = (start: string, end: string, maximumMs: number) =>
  Date.parse(end) - Date.parse(start) <= maximumMs;

/** Why a published roster is changed; required then. */
const RosterChangeReasonSchema = z.string().trim().min(10).max(1000);
export const RosterChangeQuerySchema = z.object({ reason: RosterChangeReasonSchema.optional() });

export const CreateRosterSchema = z
  .object({
    organizationUnitId: IdSchema,
    periodStart: DateTimeSchema,
    periodEnd: DateTimeSchema,
  })
  .refine((input) => isDateTimeInstantBefore(input.periodStart, input.periodEnd), {
    message: 'periodStart must be before periodEnd',
    path: ['periodEnd'],
  })
  .refine((input) => isAtMost(input.periodStart, input.periodEnd, MAX_ROSTER_PERIOD_MS), {
    message: 'A roster covers at most 93 days.',
    path: ['periodEnd'],
  });

const MinStaffingSchema = z.number().int().min(1).max(500);

export const CreateShiftSchema = z
  .object({
    startTime: DateTimeSchema,
    endTime: DateTimeSchema,
    shiftType: z.string().min(1).max(100),
    minStaffing: MinStaffingSchema,
    reason: RosterChangeReasonSchema.optional(),
  })
  .refine((input) => isDateTimeInstantBefore(input.startTime, input.endTime), {
    message: 'startTime must be before endTime',
    path: ['endTime'],
  })
  .refine((input) => isAtMost(input.startTime, input.endTime, MAX_SHIFT_DURATION_MS), {
    message: 'A shift is at most 24 hours long.',
    path: ['endTime'],
  });

export const UpdateShiftSchema = z
  .object({
    startTime: DateTimeSchema.optional(),
    endTime: DateTimeSchema.optional(),
    shiftType: z.string().min(1).max(100).optional(),
    minStaffing: MinStaffingSchema.optional(),
    reason: RosterChangeReasonSchema.optional(),
  })
  .superRefine((input, ctx) =>
    validateOptionalDateTimeRange(input, ctx, 'startTime must be before endTime'),
  );

export const AssignShiftSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema.optional(),
  reason: RosterChangeReasonSchema.optional(),
});

export const ShiftAssignmentSchema = z.object({
  id: IdSchema,
  shiftId: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  firstName: z.string(),
  lastName: z.string(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});

export const RosterUnassignResponseSchema = z.object({
  deleted: z.literal(true),
  assignmentId: IdSchema,
});

export const RosterAssignmentDetailSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  firstName: z.string(),
  lastName: z.string(),
  /** An approved absence overlaps the shift; only planners and leads are told. */
  absent: z.boolean().optional(),
});
export type RosterAssignmentDetail = z.infer<typeof RosterAssignmentDetailSchema>;

export const RosterShiftDetailSchema = z.object({
  id: IdSchema,
  rosterId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  shiftType: z.string(),
  minStaffing: z.number().int().min(1),
  assignments: z.array(RosterAssignmentDetailSchema),
});
export type RosterShiftDetail = z.infer<typeof RosterShiftDetailSchema>;

export const RosterMemberSchema = z.object({
  id: IdSchema,
  firstName: z.string(),
  lastName: z.string(),
  role: z.string(),
});

export const RosterDetailSchema = z.object({
  id: IdSchema,
  organizationUnitId: IdSchema,
  organizationUnitName: z.string(),
  periodStart: DateTimeSchema,
  periodEnd: DateTimeSchema,
  status: RosterStatusSchema,
  publishedAt: DateTimeSchema.nullable(),
  shifts: z.array(RosterShiftDetailSchema),
  members: z.array(RosterMemberSchema),
});
export type RosterDetail = z.infer<typeof RosterDetailSchema>;

export const RosterListQuerySchema = CursorQuerySchema.extend({
  organizationUnitId: IdSchema.optional(),
  status: RosterStatusSchema.optional(),
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
});
export const RosterSummarySchema = z.object({
  id: IdSchema,
  organizationUnitId: IdSchema,
  organizationUnitName: z.string(),
  periodStart: DateTimeSchema,
  periodEnd: DateTimeSchema,
  status: RosterStatusSchema,
  publishedAt: DateTimeSchema.nullable(),
  shiftCount: z.number().int().min(0),
});
export type RosterSummary = z.infer<typeof RosterSummarySchema>;
export const RosterPageSchema = CursorPageSchema(RosterSummarySchema);

export const OwnShiftsQuerySchema = z.object({
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
});
export const OwnShiftSchema = z.object({
  shiftId: IdSchema,
  rosterId: IdSchema,
  assignmentId: IdSchema,
  organizationUnitId: IdSchema,
  organizationUnitName: z.string(),
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  shiftType: z.string(),
});
export type OwnShift = z.infer<typeof OwnShiftSchema>;
export const OwnShiftsResponseSchema = z.object({ items: z.array(OwnShiftSchema) });

export const RosterDeleteResponseSchema = z.object({
  deleted: z.literal(true),
  rosterId: IdSchema,
});

export const RosterPublishResponseSchema = z.object({
  id: IdSchema,
  status: RosterStatusSchema,
  publishedAt: DateTimeSchema.nullable(),
});

export const PlanVsActualSlotSchema = z.object({
  shiftId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  shiftType: z.string(),
  minStaffing: z.number().int().min(1),
  assignedHeadcount: z.number().int().min(0),
  plannedHeadcount: z.number().int().min(0),
  actualHeadcount: z.number().int().min(0),
  delta: z.number().int(),
  compliant: z.boolean(),
  plannedDurationMinutes: z.number().min(0),
  actualCoveredMinutes: z.number().min(0),
  durationCoverageRatio: z.number().min(0),
});
export type PlanVsActualSlot = z.infer<typeof PlanVsActualSlotSchema>;

export const PlanVsActualResponseSchema = z.object({
  rosterId: IdSchema,
  periodStart: DateTimeSchema,
  periodEnd: DateTimeSchema,
  totalSlots: z.number().int().min(0),
  mismatchedSlots: z.number().int().min(0),
  complianceRate: z.number().min(0).max(1),
  understaffedSlots: z.number().int().min(0),
  coverageRate: z.number().min(0).max(1),
  overstaffedSlots: z.number().int().min(0),
  durationCoverageRate: z.number().min(0).max(1),
  slots: z.array(PlanVsActualSlotSchema),
});
