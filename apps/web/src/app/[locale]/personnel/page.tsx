'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { useMe } from '../../../shared/native-hr/use-me';
import { PersonnelDirectory } from './personnel-directory';
import { PersonnelProfilePanel } from './personnel-profile';
import { PersonnelOrganizations } from './personnel-organizations';

export default function PersonnelPage() {
  const t = useTranslations('pages.personnel');
  const me = useMe();
  const [personId, setPersonId] = useState('me');
  const [others, setOthers] = useState(false);
  return (
    <PageShell title={t('title')} description={t('description')}>
      {me.can('personnel.read') ? (
        <PersonnelDirectory
          ownId={me.id}
          selected={personId}
          onSelect={setPersonId}
          onOthers={setOthers}
        />
      ) : null}
      <PersonnelProfilePanel key={personId} personId={personId} />
      {others ? <PersonnelOrganizations /> : null}
    </PageShell>
  );
}
