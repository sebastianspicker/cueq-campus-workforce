'use client';

import { useId } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatMonthName } from './format';

/** Month and year as two lists: Firefox and Safari show `type="month"` as a bare text field. */
export function MonthField({
  label,
  value,
  onChange,
  years,
}: {
  label: string;
  /** YYYY-MM */
  value: string;
  onChange: (value: string) => void;
  /** First and last year to offer; the chosen year is always offered. */
  years?: [number, number];
}) {
  const t = useTranslations('app');
  const locale = useLocale();
  const id = useId();
  const year = Number(value.slice(0, 4));
  const month = value.slice(5, 7);
  const [first, last] = years ?? [year - 3, year + 1];
  const from = Math.min(first, year);
  const offered = Array.from(
    { length: Math.max(last, year) - from + 1 },
    (_, index) => from + index,
  );
  return (
    <div className="cq-form-field" role="group" aria-labelledby={id}>
      <span id={id} className="cq-form-label">
        {label}
      </span>
      <div className="cq-month-field">
        <select
          aria-label={t('month')}
          value={month}
          onChange={(event) => onChange(`${year}-${event.target.value}`)}
        >
          {Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0')).map(
            (option) => (
              <option key={option} value={option}>
                {formatMonthName(`2026-${option}`, locale)}
              </option>
            ),
          )}
        </select>
        <select
          aria-label={t('year')}
          value={year}
          onChange={(event) => onChange(`${event.target.value}-${month}`)}
        >
          {offered.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
