/** Bounded declarative lifecycle configuration; no scripts or employment decisions. */
import { z } from 'zod';
import { CursorQuerySchema, DateSchema, DateTimeSchema, IdSchema } from './common.js';

const TaskDefinitionSchema = z
  .object({
    key: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4000),
    responsibleKind: z.enum(['SUBJECT', 'PERSON', 'GROUP']),
    responsibleId: IdSchema.nullable(),
    dueOffsetDays: z.number().int().min(-365).max(365),
    dependsOn: z.array(z.string().max(80)).max(100),
    blocking: z.boolean(),
  })
  .strict()
  .refine((v) => (v.responsibleKind === 'SUBJECT') === (v.responsibleId === null), {
    message: 'Responsible target does not match its kind',
  });

export const LifecycleDefinitionSchema = z
  .object({ tasks: z.array(TaskDefinitionSchema).min(1).max(100) })
  .strict()
  .superRefine(({ tasks }, ctx) => {
    const keys = new Set(tasks.map((t) => t.key));
    if (
      keys.size !== tasks.length ||
      tasks.some(
        (t) =>
          new Set(t.dependsOn).size !== t.dependsOn.length ||
          t.dependsOn.some((key) => !keys.has(key)),
      )
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Task keys and dependencies must be unique and reference existing tasks',
      });
      return;
    }
    const visited = new Set<string>();
    let progress = true;
    while (progress) {
      progress = false;
      for (const task of tasks)
        if (!visited.has(task.key) && task.dependsOn.every((key) => visited.has(key))) {
          visited.add(task.key);
          progress = true;
        }
    }
    if (visited.size !== tasks.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Task dependencies must not contain cycles',
      });
  });
export const CreateLifecycleTemplateSchema = z
  .object({
    code: z.string().min(1).max(100),
    version: z.number().int().positive(),
    title: z.string().min(1).max(200),
    kind: z.enum(['ONBOARDING', 'OFFBOARDING']),
    definition: LifecycleDefinitionSchema,
  })
  .strict();
export const CreateLifecycleInstanceSchema = z
  .object({
    templateId: IdSchema,
    personId: IdSchema,
    assignmentId: IdSchema,
    eventKey: z.string().min(1).max(200),
    baseDate: DateSchema,
  })
  .strict();
export const CancelLifecycleInstanceSchema = z
  .object({ reason: z.string().trim().min(1).max(1000) })
  .strict();
export const LifecycleInstanceQuerySchema = CursorQuerySchema.extend({
  personId: IdSchema.optional(),
  assignmentId: IdSchema.optional(),
  /** FINISHED: completed or cancelled. */
  status: z.enum(['ACTIVE', 'FINISHED']).optional(),
});
export const TaskInboxQuerySchema = CursorQuerySchema.extend({
  status: z.enum(['OPEN', 'DONE']).optional(),
  assignmentId: IdSchema.optional(),
});
export const CompleteLifecycleTaskSchema = z
  .object({ status: z.enum(['DONE', 'OPEN']), reason: z.string().trim().min(1).max(1000) })
  .strict();
export const CreateTaskGroupSchema = z
  .object({ name: z.string().trim().min(1).max(200), personIds: z.array(IdSchema).min(1).max(100) })
  .strict();
export const UpdateTaskGroupMembersSchema = z
  .object({
    addPersonIds: z.array(IdSchema).max(100).default([]),
    removePersonIds: z.array(IdSchema).max(100).default([]),
  })
  .strict()
  .refine((change) => change.addPersonIds.length + change.removePersonIds.length > 0, {
    message: 'Name at least one person to add or remove',
  })
  .refine((change) => !change.addPersonIds.some((id) => change.removePersonIds.includes(id)), {
    message: 'A person cannot be added and removed at the same time',
  });
export const ActivateLifecycleTemplateSchema = z
  .object({
    /** Also retires older versions with the same code and switches their rules off. */
    retireOlderVersions: z.boolean().default(false),
  })
  .strict();
const AutomationConditionsSchema = z
  .object({
    employmentGroupId: IdSchema.optional(),
    sourceSystem: z.string().max(100).optional(),
    /** PERSON (default): joining or leaving the university. APPOINTMENT: every single appointment. */
    scope: z.enum(['PERSON', 'APPOINTMENT']).optional(),
    /** For PERSON: days between two appointments that still count as staying. Default 31. */
    maxGapDays: z.number().int().min(0).max(365).optional(),
  })
  .strict();
export const CreateLifecycleAutomationSchema = z
  .object({
    name: z.string().min(1).max(200),
    templateId: IdSchema,
    organizationUnitId: IdSchema,
    trigger: z.enum(['APPOINTMENT_START', 'APPOINTMENT_END', 'DATE']),
    triggerDate: DateSchema.nullable(),
    offsetDays: z.number().int().min(-365).max(365),
    conditions: AutomationConditionsSchema,
  })
  .strict()
  .refine((v) => (v.trigger === 'DATE') === (v.triggerDate !== null), {
    message: 'Only DATE triggers require a trigger date',
  });
export const UpdateLifecycleAutomationSchema = z.object({ enabled: z.boolean() }).strict();

export const LifecycleTemplateSchema = CreateLifecycleTemplateSchema.extend({
  id: IdSchema,
  /** Names of the people and groups the tasks name, by id. */
  responsibleNames: z.record(z.string(), z.string()).optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'RETIRED']),
  activatedAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});
export const TaskGroupSchema = CreateTaskGroupSchema.extend({
  id: IdSchema,
  /** In the order of personIds. */
  personNames: z.array(z.string()).optional(),
  createdAt: DateTimeSchema,
});
export const LifecycleAutomationSchema = z.object({
  id: IdSchema,
  name: z.string(),
  templateId: IdSchema,
  organizationUnitId: IdSchema,
  templateTitle: z.string().optional(),
  organizationUnitName: z.string().optional(),
  trigger: z.enum(['APPOINTMENT_START', 'APPOINTMENT_END', 'DATE']),
  triggerDate: DateSchema.nullable(),
  offsetDays: z.number().int(),
  conditions: AutomationConditionsSchema.strip(),
  enabled: z.boolean(),
  /** Why the rule could not start a checklist, until a complete run succeeds. */
  lastFailureCode: z.string().nullable(),
  lastFailedAt: DateTimeSchema.nullable(),
  authorizedById: IdSchema,
  createdAt: DateTimeSchema,
});
export const LifecycleInstanceSchema = CreateLifecycleInstanceSchema.extend({
  id: IdSchema,
  organizationUnitId: IdSchema,
  snapshot: z.object({
    template: z.object({
      code: z.string(),
      version: z.number().int().positive(),
      title: z.string(),
      kind: z.enum(['ONBOARDING', 'OFFBOARDING']),
    }),
    definition: LifecycleDefinitionSchema,
  }),
  status: z.enum(['ACTIVE', 'COMPLETE', 'CANCELLED']),
  createdAt: DateTimeSchema,
  personName: z.string().optional(),
  tasksDone: z.number().int().optional(),
  tasksTotal: z.number().int().optional(),
});
export const LifecycleTaskSchema = z.object({
  id: IdSchema,
  instanceId: IdSchema,
  key: z.string(),
  title: z.string(),
  description: z.string(),
  responsiblePersonId: IdSchema.nullable(),
  responsibleGroupId: IdSchema.nullable(),
  /** The responsible person or group, by name. */
  responsibleName: z.string().optional(),
  dependsOn: z.array(z.string()),
  blocking: z.boolean(),
  dueDate: DateSchema,
  status: z.enum(['OPEN', 'DONE']),
  completedAt: DateTimeSchema.nullable(),
  completedById: IdSchema.nullable(),
  createdAt: DateTimeSchema,
});
export const LifecycleInstanceDetailSchema = LifecycleInstanceSchema.extend({
  tasks: z.array(LifecycleTaskSchema).max(100),
  /** Responsible people who cannot open their task, because they lack the right to read tasks. */
  responsibleWithoutAccess: z.array(IdSchema),
  responsibleWithoutAccessNames: z.array(z.string()).optional(),
});
export const LifecycleTaskInboxItemSchema = LifecycleTaskSchema.extend({
  blockedBy: z.array(z.string()),
  personId: IdSchema,
  assignmentId: IdSchema,
  personName: z.string().optional(),
  /** Titles of the tasks in blockedBy. */
  blockedByTitles: z.array(z.string()).optional(),
});
export const LifecycleTaskHistorySchema = z.object({
  id: IdSchema,
  taskId: IdSchema,
  actorId: IdSchema,
  actorName: z.string().optional(),
  action: z.enum(['TASK_DONE', 'TASK_REOPENED']),
  reason: z.string(),
  createdAt: DateTimeSchema,
});
export const InboxQuerySchema = CursorQuerySchema.extend({
  unread: z.enum(['true', 'false']).optional(),
});
/** What waits for the signed-in person, for the navigation. */
export const InboxWaitingSchema = z.object({
  requests: z.number().int().nonnegative(),
  messages: z.number().int().nonnegative(),
});
export type InboxWaiting = z.infer<typeof InboxWaitingSchema>;
export const InboxNotificationSchema = z.object({
  id: IdSchema,
  /** Open sets: a page loaded before a new kind of message was added must still list it. */
  resourceType: z.string(),
  resourceId: IdSchema,
  messageCode: z.string(),
  /** Title of the task or document it is about, or the unit of the roster. */
  title: z.string().nullable().optional(),
  readAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});
const page = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item).max(100), nextCursor: z.string().nullable() });
export const LifecycleTemplatePageSchema = page(LifecycleTemplateSchema);
export const TaskGroupPageSchema = page(TaskGroupSchema);
export const LifecycleAutomationPageSchema = page(LifecycleAutomationSchema);
export const LifecycleInstancePageSchema = page(LifecycleInstanceSchema);
export const LifecycleTaskInboxPageSchema = page(LifecycleTaskInboxItemSchema);
export const LifecycleTaskHistoryPageSchema = page(LifecycleTaskHistorySchema);
export const InboxNotificationPageSchema = page(InboxNotificationSchema);
export type LifecycleTemplate = z.infer<typeof LifecycleTemplateSchema>;
export type LifecycleInstance = z.infer<typeof LifecycleInstanceSchema>;
export type LifecycleTask = z.infer<typeof LifecycleTaskSchema>;
export type InboxNotification = z.infer<typeof InboxNotificationSchema>;
