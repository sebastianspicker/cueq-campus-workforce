import { CursorQuerySchema, CursorPageSchema } from './common.js';
/** Runtime contracts for on-call rotations, deployments, and rest-compliance evaluation. */
import { z } from 'zod';
import {
  DateTimeSchema,
  IdSchema,
  isDateTimeInstantBefore,
  validateBookingDuration,
  validateOptionalDateTimeQueryRange,
  validateOptionalDateTimeRange,
} from './common.js';
import { RuleViolationSchema } from './time-engine.js';

export const OnCallRotationSchema = z.object({
  id: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  organizationUnitId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  rotationType: z.enum(['WEEKLY', 'DAILY', 'CUSTOM']),
  note: z.string().nullable().optional(),
  /** In lists only. */
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  organizationUnitName: z.string().optional(),
});
export type OnCallRotation = z.infer<typeof OnCallRotationSchema>;

export const CreateOnCallRotationSchema = z
  .object({
    personId: IdSchema,
    assignmentId: IdSchema.optional(),
    organizationUnitId: IdSchema,
    startTime: DateTimeSchema,
    endTime: DateTimeSchema,
    rotationType: z.enum(['WEEKLY', 'DAILY', 'CUSTOM']),
    note: z.string().max(1000).optional(),
  })
  .refine((input) => isDateTimeInstantBefore(input.startTime, input.endTime), {
    message: 'startTime must be before endTime',
    path: ['endTime'],
  });
export type CreateOnCallRotation = z.infer<typeof CreateOnCallRotationSchema>;

export const UpdateOnCallRotationSchema = z
  .object({
    assignmentId: IdSchema.optional(),
    startTime: DateTimeSchema.optional(),
    endTime: DateTimeSchema.optional(),
    rotationType: z.enum(['WEEKLY', 'DAILY', 'CUSTOM']).optional(),
    note: z.string().max(1000).nullable().optional(),
  })
  .superRefine((input, ctx) =>
    validateOptionalDateTimeRange(input, ctx, 'startTime must be before endTime'),
  );
export type UpdateOnCallRotation = z.infer<typeof UpdateOnCallRotationSchema>;

const ListOnCallQuerySchema = CursorQuerySchema.extend({
  assignmentId: IdSchema.optional(),
  personId: IdSchema.optional(),
  organizationUnitId: IdSchema.optional(),
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
  /** `desc` starts with the latest, for looking back. */
  order: z.enum(['asc', 'desc']).default('asc'),
}).superRefine((input, ctx) =>
  validateOptionalDateTimeQueryRange(input, ctx, 'from must be on or before to'),
);

export const ListOnCallRotationsQuerySchema = ListOnCallQuerySchema;

export const ListOnCallDeploymentsQuerySchema = ListOnCallQuerySchema;

export const OnCallDeploymentSchema = z.object({
  id: IdSchema,
  rotationId: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema.nullable(),
  remote: z.boolean().default(true),
  ticketReference: z.string().max(200).nullable().optional(),
  eventReference: z.string().max(200).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  /** In lists only. */
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  organizationUnitName: z.string().optional(),
});
export type OnCallDeployment = z.infer<typeof OnCallDeploymentSchema>;

export const CreateOnCallDeploymentSchema = z
  .object({
    rotationId: IdSchema,
    personId: IdSchema,
    assignmentId: IdSchema.optional(),
    startTime: DateTimeSchema,
    endTime: DateTimeSchema.optional(),
    remote: z.boolean().default(true),
    ticketReference: z.string().max(200).optional(),
    eventReference: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
  })
  .superRefine((input, ctx) => {
    validateOptionalDateTimeRange(input, ctx, 'endTime must be after startTime');
    validateBookingDuration(input, ctx);
  });
export type CreateOnCallDeployment = z.infer<typeof CreateOnCallDeploymentSchema>;

const DeploymentChangeReasonSchema = z.string().trim().min(10).max(1000);

/** What is left out stays as recorded; `null` removes a reference or description. */
export const UpdateOnCallDeploymentSchema = z
  .object({
    startTime: DateTimeSchema.optional(),
    endTime: DateTimeSchema.optional(),
    remote: z.boolean().optional(),
    ticketReference: z.string().max(200).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    reason: DeploymentChangeReasonSchema,
  })
  .superRefine((input, ctx) =>
    validateOptionalDateTimeRange(input, ctx, 'endTime must be after startTime'),
  );
export type UpdateOnCallDeployment = z.infer<typeof UpdateOnCallDeploymentSchema>;

export const RemoveOnCallDeploymentSchema = z.object({ reason: DeploymentChangeReasonSchema });
export const OnCallDeploymentDeletedSchema = z.object({
  deleted: z.literal(true),
  deploymentId: IdSchema,
});

export const OnCallComplianceCheckSchema = z.object({
  personId: IdSchema,
  rotationId: IdSchema.nullable(),
  restHoursAfterDeployment: z.number(),
  minimumRestHours: z.number(),
  compliant: z.boolean(),
  violations: z.array(RuleViolationSchema),
});
export type OnCallComplianceCheck = z.infer<typeof OnCallComplianceCheckSchema>;

export const OnCallComplianceQuerySchema = z.object({
  personId: IdSchema.optional(),
  nextShiftStart: DateTimeSchema,
});

export const OnCallPeopleQuerySchema = z.object({ organizationUnitId: IdSchema });
/** One entry per appointment in the unit that can be put on call. */
export const OnCallPeopleSchema = z.object({
  items: z.array(
    z.object({
      personId: IdSchema,
      assignmentId: IdSchema,
      label: z.string(),
      firstName: z.string(),
      lastName: z.string(),
    }),
  ),
});
export type OnCallPeople = z.infer<typeof OnCallPeopleSchema>;

export const OnCallRotationPageSchema = CursorPageSchema(OnCallRotationSchema);
export const OnCallDeploymentPageSchema = CursorPageSchema(OnCallDeploymentSchema);
