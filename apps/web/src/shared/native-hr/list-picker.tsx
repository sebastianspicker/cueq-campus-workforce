'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '../../components/FormField';
import type { ApiResponseSchema } from '../../platform/http/api-client';
import { IdEntry } from './id-entry';
import { PickerStatus } from './picker-status';
import { useNativeCollection, type NativePhase } from './use-native-resource';

type Entry = { id: string };

export interface ListPickerProps<T extends Entry> {
  label: string;
  path: string;
  schema: ApiResponseSchema<{ items: T[]; nextCursor: string | null }>;
  nameOf: (entry: T) => string;
  value: string;
  onChange: (value: string, name: string) => void;
  required?: boolean;
  error?: string | null;
  /** Text of the empty option, for example "Alle"; falls back to the generic prompt. */
  emptyLabel?: string;
  /** Also takes a typed ID, for readers whose list may lack the entry they need. */
  idEntry?: boolean;
}

/** A choice from a list the API can page through; short enough to load completely. */
export function ListPicker<T extends Entry>({
  label,
  path,
  schema,
  nameOf,
  value,
  onChange,
  required = false,
  error = null,
  emptyLabel,
  idEntry = false,
}: ListPickerProps<T>) {
  const t = useTranslations('pages.nativeHr');
  const { data, phase, refreshing, error: failure, load, more } = useNativeCollection(path, schema);
  const entries = data?.items ?? [];
  const hasMore = Boolean(data?.nextCursor) && entries.length < 1000 && !failure;
  useEffect(() => {
    if (hasMore && !refreshing) void more();
  }, [hasMore, refreshing, more]);

  if (phase === 'restricted') {
    return (
      <IdEntry
        label={label}
        value={value}
        required={required}
        error={error}
        hint={t('listClosed')}
        onCommit={(id) => onChange(id, '')}
      />
    );
  }
  const listed = entries.some((entry) => entry.id === value);
  return (
    <div>
      <FormField label={label} required={required} error={error}>
        <select
          value={value}
          required={required}
          disabled={phase === 'loading'}
          onChange={(event) => {
            const entry = entries.find(({ id }) => id === event.target.value);
            onChange(event.target.value, entry ? nameOf(entry) : '');
          }}
        >
          <option value="">{emptyLabel ?? t('choose')}</option>
          {value && !listed ? <Unlisted value={value} phase={phase} /> : null}
          {entries.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {nameOf(entry)}
            </option>
          ))}
        </select>
      </FormField>
      <PickerStatus phase={phase} empty={!entries.length} onReload={load} />
      {idEntry ? (
        <UnlistedId label={label} value={listed ? '' : value} onChange={onChange} />
      ) : null}
    </div>
  );
}

/** The name follows once the list is there; a bare id is never shown in its place. */
function Unlisted({ value, phase }: { value: string; phase: NativePhase }) {
  const t = useTranslations('pages.nativeHr');
  return (
    <option value={value}>
      {phase === 'loading' ? t('loading') : t('nameHidden', { id: value })}
    </option>
  );
}

function UnlistedId({
  label,
  value,
  onChange,
}: Pick<ListPickerProps<never>, 'label' | 'value' | 'onChange'>) {
  const t = useTranslations('pages.nativeHr');
  return (
    <details>
      <summary>{t('notListed', { label })}</summary>
      <IdEntry
        label={t('enterId', { label })}
        value={value}
        onCommit={(id) => onChange(id, id ? t('nameHidden', { id }) : '')}
      />
    </details>
  );
}
