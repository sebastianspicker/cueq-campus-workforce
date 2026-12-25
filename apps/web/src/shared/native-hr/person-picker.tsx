'use client';

import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PersonnelDirectoryPageSchema, type PersonnelDirectoryItem } from '@cueq/contracts';
import { FormField } from '../../components/FormField';
import { IdEntry } from './id-entry';
import { PickerStatus } from './picker-status';
import { useDirectoryReach } from './use-directory-reach';
import { useMe } from './use-me';
import { useNativeCollection } from './use-native-resource';

export function ChosenPerson({
  label,
  name,
  error,
  onChange,
}: {
  label: string;
  name: string;
  error: string | null;
  onChange: () => void;
}) {
  const t = useTranslations('pages.nativeHr');
  const id = useId();
  return (
    <div className="cq-form-field" role="group" aria-labelledby={id}>
      <span id={id} className="cq-form-label">
        {label}
      </span>
      <p className="cq-picker-value">
        {name}
        <button type="button" className="cq-btn-link" onClick={onChange}>
          {t('changeChoice')}
        </button>
      </p>
      {error ? <p className="cq-form-error">{error}</p> : null}
    </div>
  );
}

type Named = Pick<PersonnelDirectoryItem, 'id' | 'firstName' | 'lastName'>;

export function Matches({
  people,
  onChoose,
}: {
  people: Named[];
  onChoose: (person: Named) => void;
}) {
  const t = useTranslations('pages.nativeHr');
  if (!people.length) return null;
  return (
    <ul className="cq-picker-results" aria-label={t('matches')}>
      {people.map((person) => (
        <li key={person.id}>
          <button type="button" className="cq-btn-secondary" onClick={() => onChoose(person)}>
            {`${person.lastName}, ${person.firstName}`}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The people whose name matches, with more on request. */
function Found({ search, onChoose }: { search: string; onChoose: (person: Named) => void }) {
  const t = useTranslations('pages.nativeHr');
  const resource = useNativeCollection(
    `/v1/personnel?search=${encodeURIComponent(search)}`,
    PersonnelDirectoryPageSchema,
  );
  const people = resource.data?.items ?? [];
  return (
    <>
      <Matches people={people} onChoose={onChoose} />
      <PickerStatus
        phase={resource.phase}
        empty={resource.data !== null && !people.length}
        onReload={resource.load}
      />
      {resource.data?.nextCursor ? (
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          disabled={resource.refreshing}
          onClick={() => void resource.more()}
        >
          {t('more')}
        </button>
      ) : null}
    </>
  );
}

/**
 * Finds a person by name. Somebody who sees nobody else in the directory can also type the ID,
 * which the API checks like any other.
 */
export function PersonPicker({
  label,
  value,
  onChange,
  required = false,
  error = null,
  valueName,
}: {
  label: string;
  value: string;
  onChange: (value: string, name: string) => void;
  required?: boolean;
  error?: string | null;
  /** Name of a preset person, when the caller knows it. */
  valueName?: string;
}) {
  const t = useTranslations('pages.nativeHr');
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const reach = useDirectoryReach(useMe().id);
  if (value)
    return (
      <ChosenPerson
        label={label}
        name={chosen?.id === value ? chosen.name : valueName || t('nameHidden', { id: value })}
        error={error}
        onChange={() => onChange('', '')}
      />
    );
  if (reach.phase === 'restricted') {
    return (
      <IdEntry
        label={label}
        value={value}
        required={required}
        error={error}
        hint={t('directoryClosed')}
        onCommit={(id) => onChange(id, '')}
      />
    );
  }
  return (
    <div>
      <FormField label={label} required={required} error={error} hint={t('typeName')}>
        <input
          type="search"
          required={required}
          value={query}
          maxLength={100}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
      </FormField>
      {search ? (
        <Found
          search={search}
          onChoose={(person) => {
            const name = `${person.lastName}, ${person.firstName}`;
            setChosen({ id: person.id, name });
            setQuery('');
            onChange(person.id, name);
          }}
        />
      ) : (
        <PickerStatus phase={reach.phase} empty={false} onReload={reach.load} />
      )}
      {reach.phase === 'ready' && !reach.others ? (
        <IdEntry label={t('enterId', { label })} value="" onCommit={(id) => onChange(id, '')} />
      ) : null}
    </div>
  );
}
