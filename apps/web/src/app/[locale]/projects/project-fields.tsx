'use client';

import { ProjectPageSchema, type Project } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';

type TranslationFn = ReturnType<typeof useTranslations>;

export const emptyProject = {
  code: '',
  name: '',
  parentId: '',
  organizationUnitId: '',
  managerId: '',
  managerName: '',
  costCentre: '',
  fundingReference: '',
  budgetHours: '',
};
export type ProjectDraft = typeof emptyProject;

export function draftOf(project: Project): ProjectDraft {
  return {
    ...emptyProject,
    name: project.name,
    managerId: project.managerId,
    managerName: project.managerName ?? '',
    costCentre: project.costCentre ?? '',
    fundingReference: project.fundingReference ?? '',
    budgetHours: project.budgetHours === null ? '' : String(project.budgetHours),
  };
}

/** The fields that can also be changed later. */
export function projectBody(draft: ProjectDraft) {
  return {
    name: draft.name.trim(),
    managerId: draft.managerId,
    costCentre: draft.costCentre.trim() || null,
    fundingReference: draft.fundingReference.trim() || null,
    budgetHours: draft.budgetHours === '' ? null : Number(draft.budgetHours),
  };
}

/** Only what was edited is sent, so that saving does not undo somebody else's change. */
export function changedFields(loaded: ProjectDraft, draft: ProjectDraft) {
  const before: Record<string, unknown> = projectBody(loaded);
  return Object.fromEntries(
    Object.entries(projectBody(draft)).filter(([key, value]) => before[key] !== value),
  );
}

export function ProjectFields({
  t,
  draft,
  onChange,
  refused,
  creating = false,
}: {
  t: TranslationFn;
  draft: ProjectDraft;
  onChange: (next: ProjectDraft) => void;
  refused: ReadonlySet<string>;
  creating?: boolean;
}) {
  const set = (values: Partial<ProjectDraft>) => onChange({ ...draft, ...values });
  const text = (key: keyof ProjectDraft) => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => set({ [key]: event.target.value }),
  });
  const problem = (key: string) => (refused.has(key) ? t('checkField') : null);
  return (
    <div className="cq-grid-2">
      {creating ? (
        <FormField label={t('code')} hint={t('codeHint')} error={problem('code')} required>
          <input required maxLength={100} {...text('code')} />
        </FormField>
      ) : null}
      <FormField label={t('name')} error={problem('name')} required>
        <input required maxLength={200} {...text('name')} />
      </FormField>
      {creating ? (
        <>
          <OrganizationPicker
            label={t('unit')}
            value={draft.organizationUnitId}
            required
            error={problem('organizationUnitId')}
            onChange={(organizationUnitId) => set({ organizationUnitId })}
          />
          <ListPicker
            label={t('parent')}
            emptyLabel={t('noParent')}
            path="/v1/projects"
            schema={ProjectPageSchema}
            nameOf={(project) => `${project.code} ${project.name}`}
            value={draft.parentId}
            onChange={(parentId) => set({ parentId })}
          />
        </>
      ) : null}
      <PersonPicker
        label={t('manager')}
        value={draft.managerId}
        valueName={draft.managerName}
        required
        error={problem('managerId')}
        onChange={(managerId, managerName) => set({ managerId, managerName })}
      />
      <FormField label={t('costCentre')} error={problem('costCentre')}>
        <input maxLength={200} {...text('costCentre')} />
      </FormField>
      <FormField label={t('funding')} error={problem('fundingReference')}>
        <input maxLength={200} {...text('fundingReference')} />
      </FormField>
      <FormField label={t('budget')} error={problem('budgetHours')}>
        <input type="number" min={0} step="0.5" {...text('budgetHours')} />
      </FormField>
    </div>
  );
}
