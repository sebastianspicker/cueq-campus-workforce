'use client';

import { useState } from 'react';
import { LifecycleTemplateSchema, type LifecycleTemplate } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { TemplateEditor } from './template-editor';

type TranslationFn = ReturnType<typeof useTranslations>;

const STATE = { DRAFT: 'waiting', ACTIVE: 'done', RETIRED: 'error' } as const;

export function Templates({
  t,
  templates,
}: {
  t: TranslationFn;
  templates: {
    data: { items: LifecycleTemplate[]; nextCursor: string | null } | null;
    phase: 'loading' | 'ready' | 'error' | 'restricted' | 'unavailable';
    refreshing: boolean;
    error: string | null;
    load: () => Promise<unknown>;
  };
}) {
  const [created, setCreated] = useState(0);
  return (
    <ResourceSection
      title={t('templates')}
      resource={templates}
      empty={!templates.data?.items.length && t('noTemplates')}
    >
      <ul className="cq-list-stack">
        {templates.data?.items.map((template) => (
          <Template key={template.id} t={t} template={template} after={templates.load} />
        ))}
      </ul>
      <details>
        <summary>{t('newTemplate')}</summary>
        <TemplateEditor
          key={created}
          t={t}
          after={async () => {
            setCreated((old) => old + 1);
            await templates.load();
          }}
        />
        {created ? <p role="status">{t('templateCreated')}</p> : null}
      </details>
    </ResourceSection>
  );
}

function Template({
  t,
  template,
  after,
}: {
  t: TranslationFn;
  template: LifecycleTemplate;
  after: () => Promise<unknown>;
}) {
  // The editor is mounted on first opening and then stays, so closing it keeps what was typed.
  const [opened, setOpened] = useState(false);
  return (
    <li className="cq-list-item">
      <h3>{t('templateName', { title: template.title, version: template.version })}</h3>
      <p>
        {t(`kinds.${template.kind}`)}{' '}
        <StatusBadge
          status={template.status}
          state={STATE[template.status]}
          label={t(`templateStates.${template.status}`)}
        />
      </p>
      <ul>
        {template.definition.tasks.map((task) => (
          <li key={task.key}>
            {t('taskLine', {
              title: task.title,
              who: template.responsibleNames?.[task.responsibleId ?? ''] ?? t('subject'),
              days: task.dueOffsetDays,
            })}
          </li>
        ))}
      </ul>
      {template.status === 'DRAFT' ? (
        <details onToggle={(event) => event.currentTarget.open && setOpened(true)}>
          <summary>{t('editDraft', { title: template.title })}</summary>
          {opened ? <TemplateEditor t={t} template={template} after={after} /> : null}
        </details>
      ) : null}
      {template.status === 'ACTIVE' ? (
        <RetireTemplate t={t} template={template} after={after} />
      ) : null}
    </li>
  );
}

function RetireTemplate({
  t,
  template,
  after,
}: {
  t: TranslationFn;
  template: LifecycleTemplate;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button
        type="button"
        className="cq-btn-secondary cq-btn-sm"
        aria-label={t('retireNamed', { title: template.title, version: template.version })}
        onClick={() => setAsking(true)}
      >
        {t('retire')}
      </button>
      <StatusBanner error={mutation.error} message={mutation.message ? t('retired') : null} />
      {asking ? (
        <ConfirmDialog
          title={t('retireTitle', { title: template.title, version: template.version })}
          confirmLabel={t('retire')}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            mutation.save(
              `/v1/lifecycle/templates/${template.id}/retire`,
              {},
              LifecycleTemplateSchema,
              after,
            )
          }
        >
          <p>{t('retireEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
