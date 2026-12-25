'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PersonnelDocumentPageSchema } from '@cueq/contracts';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { PersonFilter } from '../../../shared/native-hr/person-filter';
import { useDirectoryReach } from '../../../shared/native-hr/use-directory-reach';
import { useMe } from '../../../shared/native-hr/use-me';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { DocumentCreate } from './document-create';
import { DocumentDetail } from './document-detail';
import { DocumentTable } from './document-table';

export default function DocumentsPage() {
  const t = useTranslations('pages.documents');
  const me = useMe();
  const manage = me.can('documents.manage');
  const reach = useDirectoryReach(me.id);
  // Somebody with the right for others' documents may not see the directory, and types the ID then.
  const others = manage || reach.others || (me.role !== 'EMPLOYEE' && me.can('documents.read'));
  const [person, setPerson] = useState({ id: '', name: '' });
  const [selected, setSelected] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const resource = useNativeCollection(
    `/v1/documents${person.id ? `?personId=${encodeURIComponent(person.id)}` : ''}`,
    PersonnelDocumentPageSchema,
  );
  return (
    <PageShell title={t('title')} description={t(manage ? 'descriptionManage' : 'description')}>
      {others ? (
        <PersonFilter
          label={t('whose')}
          ownHint={t('ownShown')}
          person={person}
          onChange={(next) => {
            setPerson(next);
            setSelected(null);
          }}
        />
      ) : null}
      <NativePanel
        title="documents"
        phase={resource.phase}
        refreshing={resource.refreshing}
        error={resource.error}
        reload={resource.load}
        more={resource.data?.nextCursor ? resource.more : undefined}
      >
        {resource.data?.items.length ? (
          <DocumentTable
            documents={resource.data.items}
            selected={selected}
            onSelect={setSelected}
          />
        ) : (
          <p>{t(manage ? 'noneManage' : 'none')}</p>
        )}
      </NativePanel>
      {selected ? (
        <DocumentDetail
          key={selected}
          documentId={selected}
          after={() => {
            // A new retention day or a withdrawal changes what is due.
            setChanges((count) => count + 1);
            return resource.load();
          }}
        />
      ) : null}
      {manage ? (
        <>
          <RetentionDue changes={changes} selected={selected} onSelect={setSelected} />
          <SectionCard>
            <DocumentCreate after={resource.load} onCreated={setSelected} />
          </SectionCard>
        </>
      ) : null}
    </PageShell>
  );
}

function RetentionDue({
  changes,
  selected,
  onSelect,
}: {
  /** How often a document was changed here since the page was opened. */
  changes: number;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.documents');
  const resource = useNativeCollection('/v1/documents/retention-due', PersonnelDocumentPageSchema);
  const { load } = resource;
  useEffect(() => {
    if (changes) void load();
  }, [changes, load]);
  return (
    <NativePanel
      title="documentsRetention"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      {resource.data?.items.length ? (
        <DocumentTable documents={resource.data.items} selected={selected} onSelect={onSelect} />
      ) : (
        <p>{t('noneDue')}</p>
      )}
    </NativePanel>
  );
}
