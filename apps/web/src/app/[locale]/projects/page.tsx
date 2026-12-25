'use client';

/** One's own project time first, then the projects one may see; the API decides what is allowed. */
import { useState } from 'react';
import { ProjectPageSchema, ProjectSchema, type Project } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { useSessionContext } from '../../../components/AppWorkspace';
import { FormField } from '../../../components/FormField';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { MyTime } from './my-time';
import { ProjectDetail } from './project-detail';
import { emptyProject, ProjectFields, projectBody } from './project-fields';

type TranslationFn = ReturnType<typeof useTranslations>;

export default function ProjectsPage() {
  const t = useTranslations('pages.projects');
  const { profile, assignmentId } = useSessionContext();
  const can = (name: 'projects.allocate' | 'projects.manage') =>
    Boolean(profile?.capabilities.includes(name));
  const [filter, setFilter] = useState({ search: '', archived: false });
  const [query, setQuery] = useState('archived=false');
  const [selected, setSelected] = useState<string | null>(null);
  const projects = useNativeCollection(`/v1/projects?${query}`, ProjectPageSchema);
  return (
    <PageShell title={t('title')} description={t('description')}>
      {can('projects.allocate') ? (
        assignmentId ? (
          <MyTime key={assignmentId} t={t} assignmentId={assignmentId} />
        ) : (
          <SectionCard>
            <p>{t('chooseAppointment')}</p>
          </SectionCard>
        )
      ) : null}
      <ResourceSection
        title={t('list')}
        resource={projects}
        empty={!projects.data?.items.length && t('noProjects')}
        toolbar={
          <form
            className="cq-toolbar"
            onSubmit={(event) => {
              event.preventDefault();
              const params = new URLSearchParams({ archived: String(filter.archived) });
              if (filter.search.trim()) params.set('search', filter.search.trim());
              setQuery(params.toString());
            }}
          >
            <FormField label={t('search')}>
              <input
                type="search"
                value={filter.search}
                maxLength={100}
                onChange={(event) => setFilter({ ...filter, search: event.target.value })}
              />
            </FormField>
            <label className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={filter.archived}
                onChange={(event) => setFilter({ ...filter, archived: event.target.checked })}
              />
              {t('showArchived')}
            </label>
            <button type="submit" className="cq-btn-secondary">
              {t('apply')}
            </button>
          </form>
        }
      >
        {projects.data?.items.length ? (
          <ProjectTable
            t={t}
            projects={projects.data.items}
            selected={selected}
            onSelect={setSelected}
          />
        ) : null}
      </ResourceSection>
      {selected ? (
        <ProjectDetail
          key={selected}
          t={t}
          projectId={selected}
          manage={can('projects.manage')}
          after={projects.load}
        />
      ) : null}
      {can('projects.manage') ? <CreateProject t={t} after={projects.load} /> : null}
    </PageShell>
  );
}

function ProjectTable({
  t,
  projects,
  selected,
  onSelect,
}: {
  t: TranslationFn;
  projects: Project[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('project')}</th>
            <th scope="col">{t('unit')}</th>
            <th scope="col">{t('manager')}</th>
            <th scope="col">{t('state')}</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((project) => (
            <tr key={project.id}>
              <th scope="row">
                <button
                  type="button"
                  className="cq-btn-link"
                  aria-expanded={selected === project.id}
                  onClick={() => onSelect(project.id)}
                >
                  {project.code} {project.name}
                </button>
              </th>
              <td>{project.organizationUnitName}</td>
              <td>{project.managerName}</td>
              <td>
                <StatusBadge
                  status={project.archivedAt ? 'ARCHIVED' : 'ACTIVE'}
                  label={t(project.archivedAt ? 'archived' : 'active')}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CreateProject({ t, after }: { t: TranslationFn; after: () => Promise<unknown> }) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(emptyProject);
  const [version, setVersion] = useState(0);
  return (
    <SectionCard>
      <details>
        <summary>{t('create')}</summary>
        <form
          key={version}
          className="cq-form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void mutation.save(
              '/v1/projects',
              {
                ...projectBody(draft),
                code: draft.code.trim(),
                parentId: draft.parentId || null,
                organizationUnitId: draft.organizationUnitId,
              },
              ProjectSchema,
              async () => {
                setDraft(emptyProject);
                setVersion((old) => old + 1);
                await after();
              },
            );
          }}
        >
          <ProjectFields
            t={t}
            draft={draft}
            onChange={setDraft}
            refused={mutation.refused}
            creating
          />
          <button
            type="submit"
            disabled={mutation.loading || !draft.managerId || !draft.organizationUnitId}
          >
            {t('create')}
          </button>
        </form>
        <StatusBanner error={mutation.error} message={mutation.message ? t('created') : null} />
      </details>
    </SectionCard>
  );
}
