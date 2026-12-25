'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PersonnelDirectoryPageSchema, type PersonnelDirectoryItem } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';

export function DirectoryList({
  people,
  ownId,
  selected,
  onSelect,
}: {
  people: PersonnelDirectoryItem[];
  ownId: string | null;
  selected: string;
  onSelect: (personId: string) => void;
}) {
  const t = useTranslations('pages.personnel');
  return (
    <ul className="cq-list-stack">
      {people.map((person) => {
        const target = person.id === ownId ? 'me' : person.id;
        return (
          <li key={person.id}>
            <button
              type="button"
              className="cq-btn-link"
              aria-pressed={selected === target}
              onClick={() => onSelect(target)}
            >
              {`${person.lastName}, ${person.firstName}`}
              {target === 'me' ? ` (${t('you')})` : ''}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Search by name and unit; stays hidden for people who only see their own record. */
export function PersonnelDirectory({
  ownId,
  selected,
  onSelect,
  onOthers,
}: {
  ownId: string | null;
  selected: string;
  onSelect: (personId: string) => void;
  onOthers: (visible: boolean) => void;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const [search, setSearch] = useState('');
  const [unit, setUnit] = useState('');
  const [query, setQuery] = useState('');
  const directory = useNativeCollection(`/v1/personnel${query}`, PersonnelDirectoryPageSchema);
  const people = directory.data?.items ?? [];
  const others = Boolean(query) || people.some((person) => person.id !== ownId);
  useEffect(() => {
    if (others) onOthers(true);
  }, [others, onOthers]);
  // A failed list is shown too, or nobody would learn why the search is missing.
  if (!others && directory.phase !== 'error') return null;
  return (
    <NativePanel
      title="directory"
      phase={directory.phase}
      refreshing={directory.refreshing}
      error={directory.error}
      reload={directory.load}
      more={directory.data?.nextCursor ? directory.more : undefined}
    >
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          const params = new URLSearchParams();
          if (search.trim()) params.set('search', search.trim());
          if (unit) params.set('organizationUnitId', unit);
          setQuery(params.size ? `?${params}` : '');
        }}
      >
        <div className="cq-grid-2">
          <FormField label={common('fields.search')}>
            <input
              type="search"
              value={search}
              maxLength={100}
              onChange={(event) => setSearch(event.target.value)}
            />
          </FormField>
          <OrganizationPicker value={unit} onChange={setUnit} emptyLabel={t('allUnits')} />
        </div>
        <button type="submit">{common('search')}</button>
      </form>
      {people.length ? (
        <DirectoryList people={people} ownId={ownId} selected={selected} onSelect={onSelect} />
      ) : (
        <p>{t('noMatches')}</p>
      )}
    </NativePanel>
  );
}
