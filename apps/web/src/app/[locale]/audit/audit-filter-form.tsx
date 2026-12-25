'use client';

import { useState, type FormEvent } from 'react';
import { useLocale, useMessages, type useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { PersonPicker } from '../../../shared/native-hr/person-picker';
import { useMe } from '../../../shared/native-hr/use-me';
import { addCalendarDays } from '../../../shared/time/calendar-defaults';
import type { AuditFilter } from './use-audit';

const MAX_DAYS = 366;

type TranslationFn = ReturnType<typeof useTranslations>;

/** The API refuses longer periods. */
export function tooLong(from: string, to: string): boolean {
  return Boolean(from && to) && to >= addCalendarDays(from, MAX_DAYS);
}

/** Choices named in the reader's language, sorted by name. */
function CodeSelect({
  label,
  all,
  group,
  value,
  onChange,
}: {
  label: string;
  all: string;
  group: 'actions' | 'objects';
  value: string;
  onChange: (value: string) => void;
}) {
  const locale = useLocale();
  const messages = useMessages() as unknown as {
    pages: { audit: Record<'actions' | 'objects', Record<string, string>> };
  };
  const choices = Object.entries(messages.pages.audit[group]).sort((a, b) =>
    a[1].localeCompare(b[1], locale),
  );
  return (
    <FormField label={label}>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{all}</option>
        {choices.map(([code, name]) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
    </FormField>
  );
}

/** What was chosen from a row; it is shown by name and can only be taken away. */
function Narrowed({
  t,
  draft,
  picker,
  onClear,
}: {
  t: TranslationFn;
  draft: AuditFilter;
  picker: boolean;
  onClear: (part: Partial<AuditFilter>) => void;
}) {
  const chips = [
    !picker && draft.actorId
      ? {
          text: t('onlyActor', { name: draft.actorName || t('unknownActor') }),
          clear: { actorId: '', actorName: '' },
        }
      : null,
    draft.entityId
      ? {
          text: t('onlyEntry', {
            object: t.has(`objects.${draft.entityType}`)
              ? t(`objects.${draft.entityType}`)
              : draft.entityType,
          }),
          clear: { entityId: '' },
        }
      : null,
  ].flatMap((chip) => chip ?? []);
  return chips.map((chip) => (
    <p key={chip.text}>
      {chip.text}{' '}
      <button
        type="button"
        className="cq-btn-link"
        aria-label={`${t('removeFilter')}: ${chip.text}`}
        onClick={() => onClear(chip.clear)}
      >
        {t('removeFilter')}
      </button>
    </p>
  ));
}

export function AuditFilterForm({
  t,
  filter,
  loading,
  onSubmit,
}: {
  t: TranslationFn;
  filter: AuditFilter;
  loading: boolean;
  onSubmit: (filter: AuditFilter) => void;
}) {
  const me = useMe();
  const picker = me.can('personnel.read');
  const [draft, setDraft] = useState(filter);
  const change = (part: Partial<AuditFilter>) => setDraft((old) => ({ ...old, ...part }));
  const refused = tooLong(draft.from, draft.to);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!refused) onSubmit(draft);
  }
  return (
    <form onSubmit={submit}>
      <div className="cq-grid-3">
        <FormField label={t('from')} required>
          <input
            type="date"
            required
            max={draft.to}
            value={draft.from}
            onChange={(event) => change({ from: event.target.value })}
          />
        </FormField>
        <FormField label={t('to')} required error={refused ? t('tooLong') : null}>
          <input
            type="date"
            required
            min={draft.from}
            value={draft.to}
            onChange={(event) => change({ to: event.target.value })}
          />
        </FormField>
        <CodeSelect
          label={t('object')}
          all={t('allObjects')}
          group="objects"
          value={draft.entityType}
          onChange={(entityType) => change({ entityType, entityId: '' })}
        />
        <CodeSelect
          label={t('action')}
          all={t('allActions')}
          group="actions"
          value={draft.action}
          onChange={(action) => change({ action })}
        />
        {picker ? (
          <PersonPicker
            label={t('actorPerson')}
            value={draft.actorId}
            valueName={draft.actorName || t('unknownActor')}
            onChange={(actorId, actorName) => change({ actorId, actorName })}
          />
        ) : null}
      </div>
      <Narrowed t={t} draft={draft} picker={picker} onClear={change} />
      <button type="submit" className="cq-space-top-sm" disabled={loading}>
        {t('show')}
      </button>
    </form>
  );
}
