'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  TimeTypeCategorySchema,
  TimeTypeSchema,
  WORKING_TIME_CATEGORIES,
  type TimeType,
  type TimeTypeCategory,
} from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';

export function KindList() {
  const t = useTranslations('pages.timeTypes');
  return (
    <dl className="cq-kv-grid">
      {TimeTypeCategorySchema.options.map((category) => (
        <div key={category}>
          <dt>{t(`kindName.${category}`)}</dt>
          <dd>{t(WORKING_TIME_CATEGORIES.includes(category) ? 'counts' : 'countsNot')}</dd>
        </div>
      ))}
    </dl>
  );
}

function NameFields({
  name,
  nameEn,
  onChange,
}: {
  name: string;
  nameEn: string;
  onChange: (part: { name?: string; nameEn?: string }) => void;
}) {
  const t = useTranslations('pages.timeTypes');
  return (
    <div className="cq-grid-2">
      <FormField label={t('name')} required>
        <input
          required
          maxLength={100}
          value={name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </FormField>
      <FormField label={t('nameEn')}>
        <input
          maxLength={100}
          value={nameEn}
          onChange={(event) => onChange({ nameEn: event.target.value })}
        />
      </FormField>
    </div>
  );
}

export function RenameTimeType({
  type,
  onSave,
  onClose,
}: {
  type: TimeType;
  onSave: (names: { name: string; nameEn: string | null }) => unknown;
  onClose: () => void;
}) {
  const t = useTranslations('pages.timeTypes');
  const [names, setNames] = useState({ name: type.name, nameEn: type.nameEn ?? '' });
  return (
    <SectionCard>
      <DetailHeading>{t('renameTitle', { name: type.name })}</DetailHeading>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave({ name: names.name.trim(), nameEn: names.nameEn.trim() || null });
        }}
      >
        <NameFields {...names} onChange={(part) => setNames({ ...names, ...part })} />
        <div className="cq-inline-actions">
          <button type="submit">{t('saveNames')}</button>
          <button type="button" className="cq-btn-secondary" onClick={onClose}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </SectionCard>
  );
}

const EMPTY = { code: '', name: '', nameEn: '', category: '' as TimeTypeCategory | '' };

export function CreateTimeType({ reload }: { reload: () => Promise<unknown> }) {
  const t = useTranslations('pages.timeTypes');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY);
  const change = (part: Partial<typeof EMPTY>) => setDraft((old) => ({ ...old, ...part }));
  return (
    <SectionCard>
      <h2>{t('add')}</h2>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          void mutation.save(
            '/v1/time-types',
            { ...draft, name: draft.name.trim(), nameEn: draft.nameEn.trim() || undefined },
            TimeTypeSchema,
            async () => {
              setDraft(EMPTY);
              await reload();
            },
          );
        }}
      >
        <fieldset disabled={mutation.loading}>
          <NameFields name={draft.name} nameEn={draft.nameEn} onChange={change} />
          <div className="cq-grid-2">
            <FormField label={t('code')} hint={t('codeHint')} required>
              <input
                required
                pattern="[A-Z][A-Z0-9_]{1,29}"
                value={draft.code}
                onChange={(event) => change({ code: event.target.value.toUpperCase() })}
              />
            </FormField>
            <FormField label={t('kind')} required>
              <select
                required
                value={draft.category}
                onChange={(event) =>
                  change({ category: event.target.value as TimeTypeCategory | '' })
                }
              >
                <option value="">{t('choose')}</option>
                {TimeTypeCategorySchema.options.map((category) => (
                  <option key={category} value={category}>
                    {t(`kindName.${category}`)}
                  </option>
                ))}
              </select>
            </FormField>
          </div>
          <button type="submit">{t('create')}</button>
        </fieldset>
      </form>
      <StatusBanner error={mutation.error} message={mutation.message ? t('created') : null} />
    </SectionCard>
  );
}
