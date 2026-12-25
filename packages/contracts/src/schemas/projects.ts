/** Project effort is an allocation of existing attendance, never attendance credit. */
import { z } from 'zod';
import {
  CursorPageSchema,
  CursorQuerySchema,
  DateSchema,
  DateTimeSchema,
  IdSchema,
  validateWholeMonths,
} from './common.js';
export const ProjectQuerySchema = CursorQuerySchema.extend({
  archived: z.enum(['true', 'false']).optional(),
  search: z.string().max(100).optional(),
});
export const CreateProjectSchema = z
  .object({
    code: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    parentId: IdSchema.nullable(),
    organizationUnitId: IdSchema,
    managerId: IdSchema,
    costCentre: z.string().max(200).nullable(),
    fundingReference: z.string().max(200).nullable(),
    budgetHours: z.number().nonnegative().max(1_000_000_000).nullable(),
  })
  .strict();
/** Code, parent and unit stay fixed: they identify the project and decide who may see it. */
export const UpdateProjectSchema = CreateProjectSchema.pick({
  name: true,
  managerId: true,
  costCentre: true,
  fundingReference: true,
  budgetHours: true,
})
  .partial()
  .strict()
  .refine((input) => Object.keys(input).length > 0, {
    message: 'Send at least one field to change.',
  });
export const CreateProjectMembershipSchema = z
  .object({
    personId: IdSchema,
    assignmentId: IdSchema,
    effectiveFrom: DateTimeSchema,
    effectiveTo: DateTimeSchema.nullable(),
  })
  .strict()
  .refine((v) => !v.effectiveTo || Date.parse(v.effectiveTo) > Date.parse(v.effectiveFrom), {
    message: 'Invalid membership interval',
  });
export const AllocateProjectTimeSchema = z
  .object({
    projectId: IdSchema,
    bookingId: IdSchema,
    assignmentId: IdSchema,
    minutes: z.number().int().positive().max(525_600),
    note: z.string().trim().max(2000).nullable(),
  })
  .strict();
export const ProjectTimeQuerySchema = CursorQuerySchema.extend({
  assignmentId: IdSchema,
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
  projectId: IdSchema.optional(),
});
export const ProjectReportQuerySchema = z
  .object({ from: DateSchema, to: DateSchema })
  .strict()
  .superRefine(validateWholeMonths);

export const ProjectSchema = CreateProjectSchema.extend({
  id: IdSchema,
  /** Names for the ids above; left out in the answers to changes. */
  managerName: z.string().optional(),
  organizationUnitName: z.string().optional(),
  parentName: z.string().nullable().optional(),
  archivedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export const ProjectPageSchema = CursorPageSchema(ProjectSchema);
export const ProjectMembershipSchema = z.object({
  id: IdSchema,
  projectId: IdSchema,
  personId: IdSchema,
  assignmentId: IdSchema,
  personName: z.string().optional(),
  assignmentLabel: z.string().optional(),
  effectiveFrom: DateTimeSchema,
  effectiveTo: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});
export const ProjectMembershipPageSchema = CursorPageSchema(ProjectMembershipSchema);
export const ProjectAllocationSchema = z.object({
  id: IdSchema,
  projectId: IdSchema,
  projectCode: z.string().optional(),
  projectName: z.string().optional(),
  bookingId: IdSchema,
  assignmentId: IdSchema,
  personId: IdSchema,
  minutes: z.number().int(),
  note: z.string().nullable(),
  bookingStartTime: DateTimeSchema.optional(),
  bookingEndTime: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
});
export const ProjectAllocationPageSchema = CursorPageSchema(ProjectAllocationSchema);
export const UnallocatedBookingSchema = z.object({
  bookingId: IdSchema,
  assignmentId: IdSchema,
  startTime: DateTimeSchema,
  endTime: DateTimeSchema,
  durationMinutes: z.number().int(),
  allocatedMinutes: z.number().int(),
  unallocatedMinutes: z.number().int(),
});
export const UnallocatedBookingPageSchema = CursorPageSchema(UnallocatedBookingSchema);
export const ProjectReportSchema = z.object({
  projectId: IdSchema,
  code: z.string(),
  name: z.string(),
  parentId: IdSchema.nullable(),
  from: DateSchema,
  to: DateSchema,
  suppression: z.object({
    suppressed: z.boolean(),
    minGroupSize: z.number().int(),
    population: z.number().int().nullable(),
  }),
  /** Subprojects are not included: subtracting them would expose a hidden one. */
  totals: z
    .object({
      budgetHours: z.number().nullable(),
      /** Hours in the requested months. */
      recordedHours: z.number(),
      /** Hours of the whole project; null if any month outside the range is suppressed. */
      totalRecordedHours: z.number().nullable(),
      /** Budget minus the hours of the whole project, whatever months were requested. */
      varianceHours: z.number().nullable(),
    })
    .nullable(),
});
/** @public Named in the API's OpenAPI description. */
export const ProjectArchiveSchema = z.object({ id: IdSchema, archivedAt: DateTimeSchema });
export type Project = z.infer<typeof ProjectSchema>;
export type ProjectMembership = z.infer<typeof ProjectMembershipSchema>;
export type ProjectAllocation = z.infer<typeof ProjectAllocationSchema>;
export type UnallocatedBooking = z.infer<typeof UnallocatedBookingSchema>;
export type ProjectReport = z.infer<typeof ProjectReportSchema>;
