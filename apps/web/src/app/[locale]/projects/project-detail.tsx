'use client';

import { useState } from 'react';
import { ProjectSchema, type Project } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { useFocusOnOpen } from '../../../components/use-focus-on-open';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { formatDay, formatNumber } from '../../../shared/time/format';
import { changedFields, draftOf, ProjectFields } from './project-fields';
import { ProjectMembers } from './project-members';
import { ProjectReporting } from './project-report';

type TranslationFn = ReturnType<typeof useTranslations>;

export function ProjectDetail({
  t,
  projectId,
  manage,
  after,
}: {
  t: TranslationFn;
  projectId: string;
  manage: boolean;
  after: () => Promise<unknown>;
}) {
  const { data, error, load } = useNativeResource(`/v1/projects/${projectId}`, ProjectSchema);
  const reload = () => Promise.all([load(), after()]);
  if (!data)
    return (
      <SectionCard>
        {error ? <StatusBanner error={error} /> : <LoadingSpinner label={t('loading')} />}
      </SectionCard>
    );
  return (
    <>
      <ProjectFacts t={t} project={data} manage={manage} after={reload} />
      <ProjectMembers t={t} projectId={projectId} manage={manage && !data.archivedAt} />
      <ProjectReporting t={t} project={data} />
    </>
  );
}

function ProjectFacts({
  t,
  project,
  manage,
  after,
}: {
  t: TranslationFn;
  project: Project;
  manage: boolean;
  after: () => Promise<unknown>;
}) {
  const locale = useLocale();
  const heading = useFocusOnOpen<HTMLHeadingElement>();
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  const archived = Boolean(project.archivedAt);
  const facts: Array<[string, string | null | undefined]> = [
    ['unit', project.organizationUnitName],
    ['manager', project.managerName],
    ['parent', project.parentName],
    ['costCentre', project.costCentre],
    ['funding', project.fundingReference],
    [
      'budget',
      project.budgetHours === null
        ? null
        : t('hours', { hours: formatNumber(project.budgetHours, locale) }),
    ],
    ['archivedOn', project.archivedAt ? formatDay(project.archivedAt, locale) : null],
  ];
  return (
    <SectionCard>
      <h2 ref={heading} tabIndex={-1}>
        {project.code} {project.name}
      </h2>
      <dl className="cq-kv-grid">
        {facts
          .filter(([, value]) => value)
          .map(([key, value]) => (
            <div key={key}>
              <dt>{t(key)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
      {manage ? (
        <>
          {archived ? null : <EditProject t={t} project={project} after={after} />}
          <button type="button" className="cq-btn-secondary" onClick={() => setAsking(true)}>
            {t(archived ? 'reopen' : 'archive')}
          </button>
          <StatusBanner
            error={mutation.error}
            message={mutation.message ? t(archived ? 'archivedDone' : 'reopened') : null}
          />
          {asking ? (
            <ConfirmDialog
              title={t(archived ? 'reopenTitle' : 'archiveTitle', { name: project.name })}
              confirmLabel={t(archived ? 'reopen' : 'archive')}
              onClose={() => setAsking(false)}
              onConfirm={() =>
                mutation.save(
                  `/v1/projects/${project.id}/${archived ? 'unarchive' : 'archive'}`,
                  {},
                  // The two answers differ and are not used; the list is read again.
                  { parse: (value: unknown) => value },
                  after,
                )
              }
            >
              <p>{t(archived ? 'reopenEffect' : 'archiveEffect')}</p>
            </ConfirmDialog>
          ) : null}
        </>
      ) : null}
    </SectionCard>
  );
}

function EditProject({
  t,
  project,
  after,
}: {
  t: TranslationFn;
  project: Project;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(() => draftOf(project));
  // What the form was filled with, or saved last.
  const [loaded, setLoaded] = useState(draft);
  const changes = changedFields(loaded, draft);
  return (
    <details>
      <summary>{t('edit')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.send(
            `/v1/projects/${project.id}`,
            { method: 'PATCH', body: JSON.stringify(changes) },
            ProjectSchema,
            () => {
              setLoaded(draft);
              return after();
            },
          );
        }}
      >
        <ProjectFields t={t} draft={draft} onChange={setDraft} refused={mutation.refused} />
        <button
          type="submit"
          disabled={mutation.loading || !draft.managerId || !Object.keys(changes).length}
        >
          {t('save')}
        </button>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('saved') : null} />
    </details>
  );
}
