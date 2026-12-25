'use client';

import { useState } from 'react';
import { LifecycleTemplateSchema, type LifecycleTemplate } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { ActivateTemplate } from './activate-template';
import { TaskEditor } from './task-editor';
import {
  draftOf,
  isSaved,
  newTemplateTask,
  removeTemplateTask,
  templateBody,
  type TemplateDraft,
  type TemplateTaskDraft,
} from './template-draft';

type TranslationFn = ReturnType<typeof useTranslations>;

export function TemplateEditor({
  t,
  template,
  after,
}: {
  t: TranslationFn;
  template?: LifecycleTemplate;
  after: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<TemplateDraft>(() => draftOf(template));
  const [invalid, setInvalid] = useState(false);
  const mutation = useNativeMutation();
  const set = (values: Partial<TemplateDraft>) => setDraft((old) => ({ ...old, ...values }));
  const setTasks = (change: (tasks: TemplateTaskDraft[]) => TemplateTaskDraft[]) =>
    setDraft((old) => ({ ...old, tasks: change(old.tasks) }));
  return (
    <form
      className="cq-form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        const body = templateBody(draft);
        setInvalid(!body);
        if (body)
          void mutation.send(
            template ? `/v1/lifecycle/templates/${template.id}` : '/v1/lifecycle/templates',
            { method: template ? 'PATCH' : 'POST', body: JSON.stringify(body) },
            LifecycleTemplateSchema,
            after,
          );
      }}
    >
      <div className="cq-grid-2">
        <FormField label={t('templateTitle')} required>
          <input
            required
            maxLength={200}
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
          />
        </FormField>
        <FormField label={t('kind')} required>
          <select
            value={draft.kind}
            onChange={(event) => set({ kind: event.target.value as TemplateDraft['kind'] })}
          >
            <option value="ONBOARDING">{t('kinds.ONBOARDING')}</option>
            <option value="OFFBOARDING">{t('kinds.OFFBOARDING')}</option>
          </select>
        </FormField>
        {template ? null : (
          <>
            <FormField label={t('code')} hint={t('codeHint')} required>
              <input
                required
                maxLength={100}
                value={draft.code}
                onChange={(event) => set({ code: event.target.value })}
              />
            </FormField>
            <FormField label={t('version')} required>
              <input
                type="number"
                min={1}
                step={1}
                required
                value={draft.version}
                onChange={(event) => set({ version: event.target.value })}
              />
            </FormField>
          </>
        )}
      </div>
      {draft.tasks.map((task, index) => (
        <TaskEditor
          key={task.key}
          t={t}
          number={index + 1}
          task={task}
          others={draft.tasks.filter((other) => other.key !== task.key)}
          responsibleName={template?.responsibleNames?.[task.responsibleId ?? '']}
          onChange={(values) =>
            setTasks((tasks) =>
              tasks.map((entry) => (entry.key === task.key ? { ...entry, ...values } : entry)),
            )
          }
          onRemove={
            draft.tasks.length > 1
              ? () => setTasks((tasks) => removeTemplateTask(tasks, index))
              : undefined
          }
        />
      ))}
      <div className="cq-inline-actions">
        <button
          type="button"
          className="cq-btn-secondary"
          disabled={draft.tasks.length >= 100}
          onClick={() => setTasks((tasks) => [...tasks, newTemplateTask(tasks)])}
        >
          {t('addTask')}
        </button>
        <button type="submit" disabled={mutation.loading}>
          {t('saveDraft')}
        </button>
      </div>
      <StatusBanner
        message={mutation.message ? t('draftSaved') : null}
        error={invalid ? t('invalidTemplate') : mutation.error}
      />
      {template ? (
        <ActivateTemplate
          t={t}
          template={template}
          saved={isSaved(draft, template)}
          after={after}
        />
      ) : null}
    </form>
  );
}
