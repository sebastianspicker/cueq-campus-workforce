import { CreateLifecycleTemplateSchema, type LifecycleTemplate } from '@cueq/contracts';

export type TemplateTaskDraft = ReturnType<
  typeof CreateLifecycleTemplateSchema.parse
>['definition']['tasks'][number];

export interface TemplateDraft {
  code: string;
  title: string;
  version: string;
  kind: 'ONBOARDING' | 'OFFBOARDING';
  tasks: TemplateTaskDraft[];
}

export function newTemplateTask(tasks: TemplateTaskDraft[]): TemplateTaskDraft {
  let number = tasks.length + 1;
  while (tasks.some((task) => task.key === `task-${number}`)) number += 1;
  return {
    key: `task-${number}`,
    title: '',
    description: '',
    responsibleKind: 'SUBJECT',
    responsibleId: null,
    dueOffsetDays: 0,
    dependsOn: [],
    blocking: false,
  };
}

export function removeTemplateTask(tasks: TemplateTaskDraft[], index: number) {
  const key = tasks[index]?.key;
  return tasks
    .filter((_task, position) => position !== index)
    .map((task) => ({
      ...task,
      dependsOn: task.dependsOn.filter((dependency) => dependency !== key),
    }));
}

export function draftOf(template?: LifecycleTemplate): TemplateDraft {
  return {
    code: template?.code ?? '',
    title: template?.title ?? '',
    version: template ? String(template.version) : '1',
    kind: template?.kind ?? 'ONBOARDING',
    tasks: template?.definition.tasks ?? [newTemplateTask([])],
  };
}

/** What would be sent, or null while something is missing or contradicts itself. */
export function templateBody(draft: TemplateDraft) {
  const parsed = CreateLifecycleTemplateSchema.safeParse({
    code: draft.code,
    title: draft.title,
    version: Number(draft.version),
    kind: draft.kind,
    definition: { tasks: draft.tasks },
  });
  return parsed.success ? parsed.data : null;
}

/** Activation takes the saved version, so it is only offered while the form shows just that. */
export function isSaved(draft: TemplateDraft, template: LifecycleTemplate): boolean {
  return JSON.stringify(templateBody(draft)) === JSON.stringify(templateBody(draftOf(template)));
}
