'use client';

import { useLocale, useTranslations } from 'next-intl';
import { TimeTypeListSchema, type TimeType } from '@cueq/contracts';
import { FormField } from '../../components/FormField';
import { PickerStatus } from './picker-status';
import { useNativeResource } from './use-native-resource';

const nameOf = (type: TimeType, locale: string) =>
  locale === 'en' && type.nameEn ? type.nameEn : type.name;

/** The code only where two kinds have the same name. */
export function timeTypeLabel(type: TimeType, types: TimeType[], locale: string): string {
  const name = nameOf(type, locale);
  const isUnique = types.every((other) => other.id === type.id || nameOf(other, locale) !== name);
  return isUnique ? name : `${name} (${type.code})`;
}

export function TimeTypePicker({
  label,
  value,
  onChange,
  required = false,
  emptyLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  /** Text of the empty option, e.g. "keep current"; falls back to the generic prompt. */
  emptyLabel?: string;
}) {
  const t = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const resource = useNativeResource('/v1/time-types', TimeTypeListSchema);
  const types = resource.data ?? [];
  // Without a readable catalogue the user can still type the ID.
  const showManual = resource.phase === 'restricted';
  return (
    <div>
      <FormField label={label} required={required}>
        {showManual ? (
          <input
            value={value}
            required={required}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <select
            value={value}
            required={required}
            disabled={resource.phase === 'loading'}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">{emptyLabel ?? t('choose')}</option>
            {value && !types.some((type) => type.id === value) ? (
              <option value={value}>{value}</option>
            ) : null}
            {types.map((type) => (
              <option key={type.id} value={type.id}>
                {timeTypeLabel(type, types, locale)}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <PickerStatus phase={resource.phase} empty={!types.length} onReload={resource.load} />
    </div>
  );
}
