/** Explicit appointment, effective-term, and scoped-capability HTTP contracts. */
import { z } from 'zod';
import { CursorPageSchema, CursorQuerySchema, DateTimeSchema, IdSchema } from './common.js';

export const AssignmentQuerySchema = CursorQuerySchema.extend({
  personId: IdSchema.optional(),
  at: DateTimeSchema.optional(),
});

export const AssignmentContextSchema = z.object({ assignmentId: IdSchema.optional() });
export const AssignmentOptionSchema = z.object({
  id: IdSchema,
  label: z.string(),
  legacy: z.boolean(),
  active: z.boolean(),
});
export const AssignmentOptionPageSchema = CursorPageSchema(AssignmentOptionSchema);

export const EmploymentTermSchema = z.object({
  id: IdSchema,
  effectiveFrom: DateTimeSchema.nullable(),
  effectiveTo: DateTimeSchema.nullable(),
  organizationUnitId: IdSchema,
  supervisorId: IdSchema.nullable(),
  workTimeModelId: IdSchema.nullable(),
  weeklyHours: z.number().nonnegative().nullable(),
  dailyTargetHours: z.number().nonnegative().nullable(),
  workingDays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  employmentGroupId: IdSchema,
  holidayCalendarId: IdSchema,
  /** False for people exempt from time recording. */
  recordsTime: z.boolean(),
  policyReferences: z.record(z.string(), z.string().max(200)),
});

/** A term as read, with the names of what it refers to. */
export const NamedEmploymentTermSchema = EmploymentTermSchema.extend({
  organizationUnitName: z.string().nullable(),
  supervisorName: z.string().nullable(),
  workTimeModelName: z.string().nullable(),
  employmentGroupName: z.string().nullable(),
  holidayCalendarName: z.string().nullable(),
});
export type NamedEmploymentTerm = z.infer<typeof NamedEmploymentTermSchema>;

export const EmploymentAssignmentSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  sourceSystem: z.string(),
  externalAppointmentId: z.string().nullable(),
  label: z.string(),
  legacy: z.boolean(),
  employmentStartDate: DateTimeSchema.nullable(),
  employmentEndDate: DateTimeSchema.nullable(),
  /** Saved hours and leave brought along when cueq was introduced. */
  openingBalanceHours: z.number().nullable(),
  openingLeaveYear: z.number().int().nullable(),
  openingLeaveDays: z.number().nullable(),
  terms: z.array(EmploymentTermSchema),
  termsNextCursor: z.string().nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export type EmploymentAssignment = z.infer<typeof EmploymentAssignmentSchema>;
export const EmploymentAssignmentPageSchema = CursorPageSchema(EmploymentAssignmentSchema);

export const NamedEmploymentAssignmentPageSchema = CursorPageSchema(
  EmploymentAssignmentSchema.extend({ terms: z.array(NamedEmploymentTermSchema) }),
);
export const NamedEmploymentTermPageSchema = CursorPageSchema(NamedEmploymentTermSchema);
export const WorkTimeModelOptionPageSchema = CursorPageSchema(
  z.object({ id: IdSchema, name: z.string() }),
);

export const CreateEmploymentTermSchema = EmploymentTermSchema.omit({ id: true })
  .extend({
    effectiveFrom: DateTimeSchema,
    weeklyHours: z.number().positive().max(168),
    dailyTargetHours: z.number().nonnegative().max(24),
    /** Left out: true for a new appointment, unchanged for a later term. */
    recordsTime: z.boolean().optional(),
  })
  .refine(
    (term) => !term.effectiveTo || Date.parse(term.effectiveFrom) < Date.parse(term.effectiveTo),
    {
      message: 'effectiveTo must be after effectiveFrom',
      path: ['effectiveTo'],
    },
  );

export const CreateEmploymentAssignmentSchema = z
  .object({
    personId: IdSchema,
    sourceSystem: z.string().min(1).max(100),
    externalAppointmentId: z.string().min(1).max(200).nullable(),
    label: z.string().min(1).max(200),
    employmentStartDate: DateTimeSchema.nullable(),
    employmentEndDate: DateTimeSchema.nullable(),
    openingBalanceHours: z.number().min(-10_000).max(10_000).nullable().default(null),
    openingLeaveYear: z.number().int().min(2000).max(2100).nullable().default(null),
    openingLeaveDays: z.number().min(0).max(366).nullable().default(null),
    term: CreateEmploymentTermSchema,
  })
  .refine(
    (appointment) =>
      (appointment.openingLeaveYear === null) === (appointment.openingLeaveDays === null),
    { message: 'Opening leave needs both a year and a number of days', path: ['openingLeaveDays'] },
  )
  .refine(
    ({ employmentStartDate: start, employmentEndDate: end }) =>
      !start || !end || Date.parse(start) <= Date.parse(end),
    { message: 'The last day cannot lie before the first day', path: ['employmentEndDate'] },
  );

/** What an appointment brought along at go-live; all three values are replaced together. */
export const SetOpeningValuesSchema = z
  .object({
    openingBalanceHours: z.number().min(-10_000).max(10_000).nullable(),
    openingLeaveYear: z.number().int().min(2000).max(2100).nullable(),
    openingLeaveDays: z.number().min(0).max(366).nullable(),
    reason: z.string().trim().min(1).max(1000),
    expectedUpdatedAt: DateTimeSchema,
  })
  .strict()
  .refine((values) => (values.openingLeaveYear === null) === (values.openingLeaveDays === null), {
    message: 'Opening leave needs both a year and a number of days',
    path: ['openingLeaveDays'],
  });

/** Exempts a running or coming term from time recording. */
export const ExemptTermFromRecordingSchema = z
  .object({ reason: z.string().trim().min(10).max(1000) })
  .strict();

/** The last day of an appointment; null removes the end date. */
export const ChangeEmploymentEndDateSchema = z
  .object({
    employmentEndDate: DateTimeSchema.nullable(),
    reason: z.string().trim().min(1).max(1000),
    expectedUpdatedAt: DateTimeSchema,
  })
  .strict();

/** A record that a contract change touches; `to` is null for a running booking. */
export const EmploymentRecordSchema = z.object({
  kind: z.enum(['BOOKING', 'ABSENCE', 'TIME_ACCOUNT', 'SHIFT', 'ON_CALL_ROTATION']),
  id: IdSchema,
  from: DateTimeSchema,
  to: DateTimeSchema.nullable(),
});
export type EmploymentRecord = z.infer<typeof EmploymentRecordSchema>;

export const HrCapabilitySchema = z.enum([
  'personnel.read',
  'personnel.manage',
  'profile.request',
  'profile.approve',
  'projects.read',
  'projects.manage',
  'projects.allocate',
  'lifecycle.manage',
  'tasks.read',
  'tasks.complete',
  'documents.read',
  'documents.manage',
  'documents.acknowledge',
  'hr.reconcile',
]);
export type HrCapability = z.infer<typeof HrCapabilitySchema>;
/** The self-service rights that may be switched on for everyone, each for one's own data only. */
export const DefaultCapabilitySchema = z.enum([
  'personnel.read',
  'profile.request',
  'documents.read',
  'documents.acknowledge',
]);
export const EnableDefaultCapabilitySchema = z
  .object({ capability: DefaultCapabilitySchema, reason: z.string().trim().min(1).max(1000) })
  .strict();
export const DefaultCapabilityItemSchema = z.object({
  capability: DefaultCapabilitySchema,
  enabledById: IdSchema,
  reason: z.string(),
  createdAt: DateTimeSchema,
});
/** @public Named in the API's OpenAPI description. */
export const DefaultCapabilityListSchema = CursorPageSchema(DefaultCapabilityItemSchema);
export const NamedDefaultCapabilityListSchema = CursorPageSchema(
  DefaultCapabilityItemSchema.extend({ enabledByName: z.string().nullable() }),
);
export const CapabilityScopeSchema = z.enum([
  'SELF',
  'PERSON',
  'ORGANIZATION',
  'PROJECT',
  'GLOBAL',
]);
/** What HR has to look at after a new term was saved. */
export const EmploymentReviewItemSchema = EmploymentRecordSchema.extend({
  kind: z.enum([...EmploymentRecordSchema.shape.kind.options, 'CAPABILITY_GRANT']),
  reason: z.enum(['LEAVE_DAYS_CHANGED', 'OTHER_UNIT', 'ACTIVE_GRANT']),
  /** Only for absences whose number of days changed. */
  previousDays: z.number().nullable(),
  days: z.number().nullable(),
  /** Only for grants: what the person may still do after moving to another unit. */
  capability: HrCapabilitySchema.optional(),
  scope: CapabilityScopeSchema.optional(),
});
export type EmploymentReviewItem = z.infer<typeof EmploymentReviewItemSchema>;
export type CapabilityScope = z.infer<typeof CapabilityScopeSchema>;
export const AppendedEmploymentTermSchema = EmploymentTermSchema.extend({
  review: z.array(EmploymentReviewItemSchema),
});

export const CreateCapabilityGrantSchema = z
  .object({
    granteeId: IdSchema,
    capability: HrCapabilitySchema,
    scope: CapabilityScopeSchema,
    targetId: IdSchema.nullable(),
    activeFrom: DateTimeSchema,
    activeTo: DateTimeSchema.nullable(),
    reason: z.string().min(1).max(1000),
  })
  .superRefine((grant, ctx) => {
    if ((grant.scope === 'SELF' || grant.scope === 'GLOBAL') !== (grant.targetId === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetId'],
        message: 'Target does not match scope',
      });
    }
    if (grant.activeTo && Date.parse(grant.activeTo) <= Date.parse(grant.activeFrom)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['activeTo'],
        message: 'Invalid grant interval',
      });
    }
  });

export const CapabilityGrantQuerySchema = CursorQuerySchema.extend({
  granteeId: IdSchema.optional(),
  capability: HrCapabilitySchema.optional(),
  active: z.enum(['true', 'false']).optional(),
});
export const RevokeCapabilityGrantSchema = z
  .object({ reason: z.string().trim().min(1).max(1000).optional() })
  .strict();

export const CreateEmploymentGroupSchema = z
  .object({
    code: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    version: z.number().int().positive(),
    leavePolicy: z.record(z.string(), z.unknown()),
  })
  .strict();
export const CreateHolidayCalendarSchema = z
  .object({
    code: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    version: z.number().int().positive(),
    holidayDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(1000),
    /** Statutory holidays of this state fill years without entered dates. */
    region: z.enum(['DE-NW']).nullable().default(null),
  })
  .strict();

export const CapabilityGrantSchema = z.object({
  id: IdSchema,
  granteeId: IdSchema,
  capability: HrCapabilitySchema,
  scope: CapabilityScopeSchema,
  targetId: IdSchema.nullable(),
  activeFrom: DateTimeSchema,
  activeTo: DateTimeSchema.nullable(),
  /** The first grants of an installation come from the server command. */
  grantedById: z.union([IdSchema, z.literal('system:bootstrap')]),
  reason: z.string(),
  revokedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});
/** @public Named in the API's OpenAPI description. */
export const CapabilityGrantPageSchema = CursorPageSchema(CapabilityGrantSchema);
export const NamedCapabilityGrantSchema = CapabilityGrantSchema.extend({
  granteeName: z.string().nullable(),
  grantedByName: z.string().nullable(),
  targetName: z.string().nullable(),
});
export const NamedCapabilityGrantPageSchema = CursorPageSchema(NamedCapabilityGrantSchema);
export type NamedCapabilityGrant = z.infer<typeof NamedCapabilityGrantSchema>;
export const EmploymentGroupSchema = CreateEmploymentGroupSchema.extend({
  id: IdSchema,
  legacyReference: z.boolean(),
  createdAt: DateTimeSchema,
});
export const HolidayCalendarSchema = CreateHolidayCalendarSchema.extend({
  id: IdSchema,
  legacyReference: z.boolean(),
  createdAt: DateTimeSchema,
});
export const EmploymentGroupPageSchema = CursorPageSchema(EmploymentGroupSchema);
export const HolidayCalendarPageSchema = CursorPageSchema(HolidayCalendarSchema);
/** @public Named in the API's OpenAPI description. */
export const EmploymentTermPageSchema = CursorPageSchema(EmploymentTermSchema);

export const EmploymentAssignmentRecordSchema = EmploymentAssignmentSchema.omit({
  terms: true,
  termsNextCursor: true,
});
