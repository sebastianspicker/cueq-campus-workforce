import { CursorQuerySchema, CursorPageSchema } from './common.js';
/** Runtime contracts for workflow policy, delegation, actions, state, and audit trails. */
import { z } from 'zod';
import { DateSchema, DateTimeSchema, IdSchema, isDateTimeInstantBefore } from './common.js';
import { AbsenceTypeSchema } from './absence.js';

export const WorkflowTypeSchema = z.enum([
  'LEAVE_REQUEST',
  'BOOKING_CORRECTION',
  'SHIFT_SWAP',
  'OVERTIME_APPROVAL',
  'POST_CLOSE_CORRECTION',
]);
export type WorkflowType = z.infer<typeof WorkflowTypeSchema>;

export const WorkflowStatusSchema = z.enum([
  'DRAFT',
  'SUBMITTED',
  'PENDING',
  'ESCALATED',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);

export const WorkflowActionSchema = z.enum(['APPROVE', 'REJECT', 'DELEGATE', 'CANCEL']);
export type WorkflowAction = z.infer<typeof WorkflowActionSchema>;

export const WorkflowInstanceSchema = z.object({
  id: IdSchema,
  type: WorkflowTypeSchema,
  status: WorkflowStatusSchema,
  requesterId: IdSchema,
  /** The person the request is about; never decides it. */
  subjectPersonId: IdSchema.nullable().optional(),
  assignmentId: IdSchema.nullable(),
  approverId: IdSchema.nullable(),
  entityType: z.string(),
  entityId: IdSchema,
  reason: z.string().nullable(),
  decisionReason: z.string().nullable().optional(),
  submittedAt: DateTimeSchema.nullable().optional(),
  dueAt: DateTimeSchema.nullable().optional(),
  escalatedAt: DateTimeSchema.nullable().optional(),
  escalationLevel: z.number().int().nonnegative().default(0),
  requestPayload: z.unknown().nullable().optional(),
  delegationTrail: z.array(z.string()).nullable().optional(),
  decidedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});

/** Answer to a request about booked time; `lockedPeriod` is the month that is already closed for it. */
export const BookingRequestResponseSchema = WorkflowInstanceSchema.extend({
  lockedPeriod: z
    .object({ periodStart: DateTimeSchema, periodEnd: DateTimeSchema, status: z.string() })
    .nullable(),
});

/** Decision fields and rules shared by the HTTP body and the domain command, so they cannot drift. */
const workflowDecisionFields = {
  assignmentId: IdSchema.optional(),
  action: WorkflowActionSchema.optional(),
  decision: z.enum(['APPROVED', 'REJECTED']).optional(),
  reason: z.string().max(1000).optional(),
  delegateToId: IdSchema.optional(),
};

function refineWorkflowDecision(
  value: { action?: string; decision?: string; delegateToId?: string; reason?: string },
  ctx: z.RefinementCtx,
) {
  if (!value.action && !value.decision) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'action or decision is required',
      path: ['action'],
    });
  }

  if (value.action && value.decision) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'action and decision cannot be provided together',
      path: ['decision'],
    });
  }

  if ((value.action === 'REJECT' || value.decision === 'REJECTED') && !value.reason?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Give a reason for the rejection.',
      path: ['reason'],
    });
  }

  if (value.action === 'DELEGATE' && !value.delegateToId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'delegateToId is required for DELEGATE action',
      path: ['delegateToId'],
    });
  }
}

export const WorkflowDecisionCommandSchema = z
  .object({ workflowId: IdSchema, ...workflowDecisionFields })
  .superRefine(refineWorkflowDecision);
export type WorkflowDecisionCommand = z.infer<typeof WorkflowDecisionCommandSchema>;

/**
 * ASSIGNED: open and waiting for me. HR: open and waiting for HR. MINE: filed by or about me.
 * ALL (HR/Admin): everything. Without a scope, everything the actor is involved in (HR: all).
 */
export const WorkflowInboxScopeSchema = z.enum(['ASSIGNED', 'HR', 'MINE', 'ALL']);
export type WorkflowInboxScope = z.infer<typeof WorkflowInboxScopeSchema>;

export const WorkflowInboxQuerySchema = CursorQuerySchema.extend({
  scope: WorkflowInboxScopeSchema.optional(),
  actorAssignmentId: IdSchema.optional(),
  assignmentId: IdSchema.optional(),
  status: WorkflowStatusSchema.optional(),
  type: WorkflowTypeSchema.optional(),
  overdueOnly: z
    .union([z.boolean(), z.literal('true'), z.literal('false')])
    .transform((value) => value === true || value === 'true')
    .optional(),
});
export type WorkflowInboxQuery = z.infer<typeof WorkflowInboxQuerySchema>;

/** The stored request payload of a leave request, also of one that takes days back. */
export const LeaveRequestPayloadSchema = z.object({
  type: AbsenceTypeSchema,
  startDate: DateSchema,
  endDate: DateSchema,
  removeDays: z.number().nonnegative().optional(),
});

const BookingFactsSchema = z.object({
  startTime: DateTimeSchema,
  endTime: DateTimeSchema.nullable(),
  timeTypeCode: z.string().nullable(),
});

const PersonFactsSchema = z.object({ id: z.string(), name: z.string().nullable() });

/** What is asked for, typed per workflow type. Notes and sickness details are never part of it. */
export const WorkflowFactsSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('LEAVE_REQUEST'),
    absenceType: AbsenceTypeSchema,
    startDate: DateSchema,
    endDate: DateSchema,
    /** Working days asked for, or taken back. */
    days: z.number().nullable(),
    takesDaysBack: z.object({ from: DateSchema, to: DateSchema }).nullable(),
  }),
  z.object({
    type: z.literal('BOOKING_CORRECTION'),
    before: BookingFactsSchema.nullable(),
    after: BookingFactsSchema.nullable(),
  }),
  z.object({
    type: z.literal('SHIFT_SWAP'),
    shift: z
      .object({ startTime: DateTimeSchema, endTime: DateTimeSchema, shiftType: z.string() })
      .nullable(),
    from: PersonFactsSchema,
    to: PersonFactsSchema,
  }),
  z.object({
    type: z.literal('OVERTIME_APPROVAL'),
    periodStart: DateTimeSchema,
    periodEnd: DateTimeSchema,
    hours: z.number(),
    /** Already approved for an overlapping period of the same appointment. */
    approvedHours: z.number(),
  }),
  z.object({
    type: z.literal('POST_CLOSE_CORRECTION'),
    periodStart: DateTimeSchema.nullable(),
    periodEnd: DateTimeSchema.nullable(),
    organizationUnitName: z.string().nullable(),
  }),
]);
export type WorkflowFacts = z.infer<typeof WorkflowFactsSchema>;

/** One station of a request; `personId` is who submitted, received or decided it. */
export const WorkflowHistoryStepSchema = z.object({
  step: z.enum(['SUBMITTED', 'HANDED_OVER', 'APPROVED', 'REJECTED', 'CANCELLED']),
  at: DateTimeSchema,
  personId: z.string().nullable(),
  personName: z.string().nullable(),
});
export type WorkflowHistoryStep = z.infer<typeof WorkflowHistoryStepSchema>;

export const WorkflowInboxItemSchema = WorkflowInstanceSchema.omit({ requestPayload: true }).extend(
  {
    isOverdue: z.boolean(),
    availableActions: z.array(WorkflowActionSchema),
    requesterName: z.string().nullable(),
    subjectName: z.string().nullable(),
    approverName: z.string().nullable(),
    facts: WorkflowFactsSchema.nullable(),
    history: z.array(WorkflowHistoryStepSchema),
  },
);
export type WorkflowInboxItem = z.infer<typeof WorkflowInboxItemSchema>;

export const WorkflowApproverRoleSchema = z.enum(['TEAM_LEAD', 'SHIFT_PLANNER', 'HR', 'ADMIN']);
type WorkflowApproverRole = z.infer<typeof WorkflowApproverRoleSchema>;

/** Which roles may decide each kind of request. */
export const WORKFLOW_APPROVER_ROLES: Record<WorkflowType, readonly WorkflowApproverRole[]> = {
  LEAVE_REQUEST: ['TEAM_LEAD', 'HR', 'ADMIN'],
  BOOKING_CORRECTION: ['TEAM_LEAD', 'HR', 'ADMIN'],
  POST_CLOSE_CORRECTION: ['HR', 'ADMIN'],
  SHIFT_SWAP: ['SHIFT_PLANNER', 'HR', 'ADMIN'],
  OVERTIME_APPROVAL: ['TEAM_LEAD', 'HR', 'ADMIN'],
};

export const WorkflowPolicySchema = z.object({
  id: IdSchema,
  type: WorkflowTypeSchema,
  escalationDeadlineHours: z.number().int().positive(),
  escalationRoles: z.array(WorkflowApproverRoleSchema).min(1).max(5),
  maxDelegationDepth: z.number().int().min(1).max(10),
  activeFrom: DateTimeSchema,
  activeTo: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export type WorkflowPolicy = z.infer<typeof WorkflowPolicySchema>;
export const WorkflowPolicyListSchema = z.array(WorkflowPolicySchema);

export const WorkflowPolicyHistorySchema = z.object({
  entries: z.array(WorkflowPolicySchema),
  total: z.number().int().nonnegative(),
});

export const WorkflowPolicyUpsertSchema = z.object({
  /** At most a year. */
  escalationDeadlineHours: z.number().int().positive().max(8760),
  escalationRoles: z.array(WorkflowApproverRoleSchema).min(1).max(5),
  maxDelegationDepth: z.number().int().min(1).max(10).default(5),
  /** The policy the change was based on; null when none existed. Refused if it is outdated. */
  expectedPolicyId: IdSchema.nullable().optional(),
});
export type WorkflowPolicyUpsert = z.infer<typeof WorkflowPolicyUpsertSchema>;

export const WorkflowDelegationRuleSchema = z.object({
  id: IdSchema,
  delegatorId: IdSchema,
  delegateId: IdSchema,
  workflowType: WorkflowTypeSchema.nullable(),
  organizationUnitId: IdSchema.nullable(),
  activeFrom: DateTimeSchema,
  activeTo: DateTimeSchema.nullable(),
  isActive: z.boolean(),
  priority: z.number().int().nonnegative(),
  createdById: IdSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
  delegatorName: z.string().nullable(),
  delegateName: z.string().nullable(),
});
export type WorkflowDelegationRule = z.infer<typeof WorkflowDelegationRuleSchema>;

export const CreateWorkflowDelegationRuleSchema = z
  .object({
    delegatorId: IdSchema,
    delegateId: IdSchema,
    workflowType: WorkflowTypeSchema.optional(),
    organizationUnitId: IdSchema.optional(),
    activeFrom: DateTimeSchema,
    activeTo: DateTimeSchema.optional(),
    isActive: z.boolean().optional(),
    priority: z.number().int().nonnegative().max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.delegatorId === value.delegateId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'delegator and delegate must differ',
        path: ['delegateId'],
      });
    }

    if (value.activeTo && !isDateTimeInstantBefore(value.activeFrom, value.activeTo)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'activeTo must be after activeFrom',
        path: ['activeTo'],
      });
    }
  });

export const UpdateWorkflowDelegationRuleSchema = z
  .object({
    delegateId: IdSchema.optional(),
    workflowType: WorkflowTypeSchema.optional().nullable(),
    organizationUnitId: IdSchema.optional().nullable(),
    activeFrom: DateTimeSchema.optional(),
    activeTo: DateTimeSchema.optional().nullable(),
    isActive: z.boolean().optional(),
    priority: z.number().int().nonnegative().max(1000).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.activeFrom &&
      value.activeTo &&
      !isDateTimeInstantBefore(value.activeFrom, value.activeTo)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'activeTo must be after activeFrom',
        path: ['activeTo'],
      });
    }
  });

export const WorkflowDecisionBodySchema = z
  .object(workflowDecisionFields)
  .superRefine(refineWorkflowDecision);

export const WorkflowDelegationQuerySchema = z.object({
  delegatorId: IdSchema.optional(),
  workflowType: WorkflowTypeSchema.optional(),
});

/** Who may stand in for a delegator; without a type only people who may decide every kind. */
export const WorkflowDelegationCandidateQuerySchema = z.object({
  delegatorId: IdSchema,
  workflowType: WorkflowTypeSchema.optional(),
});
export const WorkflowDelegationCandidateListSchema = z.array(
  z.object({ id: IdSchema, name: z.string() }),
);
export type WorkflowDelegationCandidate = z.infer<
  typeof WorkflowDelegationCandidateListSchema
>[number];

export const ShiftSwapRequestSchema = z
  .object({
    shiftId: IdSchema,
    assignmentId: IdSchema.optional(),
    fromPersonId: IdSchema,
    toPersonId: IdSchema,
    toAssignmentId: IdSchema.optional(),
    reason: z.string().min(10).max(1000),
  })
  .superRefine((value, ctx) => {
    if (value.fromPersonId === value.toPersonId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'fromPersonId and toPersonId must differ',
        path: ['toPersonId'],
      });
    }
  });

export const ShiftSwapConsentSchema = z.object({ accept: z.boolean() }).strict();
/** A swap waiting for the answer of the colleague who would take the shift. */
export const ShiftSwapConsentItemSchema = z.object({
  workflowId: IdSchema,
  shiftId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  shiftType: z.string(),
  organizationUnitId: IdSchema,
  organizationUnitName: z.string(),
  fromPersonId: IdSchema,
  fromPersonName: z.string(),
  reason: z.string(),
});
export const ShiftSwapConsentListSchema = z.object({ items: z.array(ShiftSwapConsentItemSchema) });

const OvertimeApprovalFieldsSchema = z.object({
  personId: IdSchema,
  assignmentId: IdSchema.optional(),
  periodStart: DateTimeSchema,
  periodEnd: DateTimeSchema,
  overtimeHours: z.number().positive(),
  reason: z.string().min(10).max(1000),
  /** HR confirms further hours for a period that already has approved ones. */
  supplement: z.boolean().optional(),
});
const endsAfterStart = (value: { periodStart: string; periodEnd: string }) =>
  isDateTimeInstantBefore(value.periodStart, value.periodEnd);
const PERIOD_ORDER = { message: 'periodEnd must be after periodStart', path: ['periodEnd'] };

/** The stored request; older ones may exceed the limits of a new request. */
export const OvertimeApprovalPayloadSchema = OvertimeApprovalFieldsSchema.refine(
  endsAfterStart,
  PERIOD_ORDER,
);

export const OvertimeApprovalRequestSchema = OvertimeApprovalFieldsSchema.extend({
  overtimeHours: z.number().positive().max(1000).multipleOf(0.01),
}).refine(endsAfterStart, PERIOD_ORDER);

export const WorkflowInboxItemPageSchema = CursorPageSchema(WorkflowInboxItemSchema);
