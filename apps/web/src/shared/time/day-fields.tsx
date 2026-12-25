'use client';

import { useTranslations } from 'next-intl';
import { FormField } from '../../components/FormField';

/** The first and the last day of an absence, both counted. */
export function DayFields({
  first,
  last,
  min,
  max,
  onChange,
}: {
  first: string;
  last: string;
  min: string;
  max: string;
  onChange: (days: { first?: string; last?: string }) => void;
}) {
  const t = useTranslations('pages.closing');
  return (
    <>
      <FormField label={t('correct.firstDay')} required>
        <input
          type="date"
          required
          min={min}
          max={max}
          value={first}
          onChange={(event) => onChange({ first: event.target.value })}
        />
      </FormField>
      <FormField label={t('correct.lastDay')} required>
        <input
          type="date"
          required
          min={first || min}
          max={max}
          value={last}
          onChange={(event) => onChange({ last: event.target.value })}
        />
      </FormField>
    </>
  );
}
