'use client';

import { useTranslations } from 'next-intl';
import { ProjectPageSchema } from '@cueq/contracts';
import { ListPicker } from '../../../shared/native-hr/list-picker';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import type { GrantDraft } from './grant-logic';

/** What the scope points at, chosen by name. */
export function GrantTarget({
  draft,
  onChange,
}: {
  draft: GrantDraft;
  onChange: (targetId: string, targetName: string) => void;
}) {
  const t = useTranslations('pages.hrAdmin');
  const shared = { value: draft.targetId, onChange, required: true };
  if (draft.scope === 'PERSON')
    return <PersonPicker {...shared} label={t('targetPerson')} valueName={draft.targetName} />;
  if (draft.scope === 'ORGANIZATION') return <OrganizationPicker {...shared} />;
  if (draft.scope === 'PROJECT')
    return (
      <ListPicker
        {...shared}
        label={t('targetProject')}
        path="/v1/projects"
        schema={ProjectPageSchema}
        nameOf={(project) => `${project.code} ${project.name}`}
      />
    );
  return null;
}
