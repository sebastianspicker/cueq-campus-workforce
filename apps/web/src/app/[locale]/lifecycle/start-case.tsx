'use client';

import { useState } from 'react';
import {
  EmploymentAssignmentPageSchema,
  LifecycleInstanceDetailSchema,
  type LifecycleTemplate,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { startOnce } from './start-key';

type TranslationFn = ReturnType<typeof useTranslations>;

const EMPTY = { templateId: '', personId: '', assignmentId: '', baseDate: '' };

export function StartCase({
  t,
  templates,
  after,
}: {
  t: TranslationFn;
  /** Null when the person may not see templates. */
  templates: LifecycleTemplate[] | null;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY);
  const set = (values: Partial<typeof EMPTY>) => setDraft((old) => ({ ...old, ...values }));
  return (
    <details>
      <summary>{t('startCase')}</summary>
      {templates?.length ? (
        <form
          className="cq-form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void startOnce(
              (eventKey) =>
                mutation.save(
                  '/v1/lifecycle/instances',
                  { ...draft, eventKey },
                  LifecycleInstanceDetailSchema,
                  () => after(),
                ),
              draft.baseDate,
            ).then((started) => {
              if (started) setDraft(EMPTY);
            });
          }}
        >
          <div className="cq-grid-2">
            <FormField label={t('template')} required>
              <select
                required
                value={draft.templateId}
                onChange={(event) => set({ templateId: event.target.value })}
              >
                <option value="">{t('choose')}</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {t('templateName', { title: template.title, version: template.version })}
                  </option>
                ))}
              </select>
            </FormField>
            <PersonPicker
              label={t('person')}
              required
              value={draft.personId}
              onChange={(personId) => set({ personId, assignmentId: '' })}
            />
            {draft.personId ? (
              <ListPicker
                key={draft.personId}
                label={t('appointment')}
                required
                path={`/v1/employment/assignments?personId=${draft.personId}`}
                schema={EmploymentAssignmentPageSchema}
                nameOf={(assignment) => assignment.label}
                value={draft.assignmentId}
                onChange={(assignmentId) => set({ assignmentId })}
              />
            ) : null}
            <FormField label={t('baseDate')} hint={t('baseDateHint')} required>
              <input
                type="date"
                required
                value={draft.baseDate}
                onChange={(event) => set({ baseDate: event.target.value })}
              />
            </FormField>
          </div>
          <button type="submit" disabled={mutation.loading || !draft.assignmentId}>
            {t('startCase')}
          </button>
        </form>
      ) : (
        <p>{t(templates ? 'noActiveTemplate' : 'templateClosed')}</p>
      )}
      <StatusBanner error={mutation.error} message={mutation.message ? t('started') : null} />
    </details>
  );
}
