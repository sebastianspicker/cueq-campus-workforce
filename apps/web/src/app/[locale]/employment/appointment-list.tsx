'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { EmploymentAssignment } from '@cueq/contracts';
import { formatDay, formatHours, formatNumber } from '../../../shared/time/format';

/** The chosen appointment; one's own current one, or the only one, needs no choosing. */
export function openedAppointment<T extends { id: string }>(
  items: T[],
  selected: string | null,
  ownId: string | null,
): T | undefined {
  return (
    items.find((item) => item.id === selected) ??
    items.find((item) => item.id === ownId) ??
    (items.length === 1 ? items[0] : undefined)
  );
}

export function AppointmentList({
  items,
  selected,
  empty,
  onSelect,
}: {
  items: EmploymentAssignment[];
  selected: string | null;
  empty: string;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('pages.employment');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  if (!items.length) return <p>{empty}</p>;
  return (
    <ul className="cq-list-stack">
      {items.map((item) => (
        <li key={item.id} className="cq-list-item">
          <button
            type="button"
            className="cq-btn-link"
            aria-pressed={selected === item.id}
            onClick={() => onSelect(item.id)}
          >
            {item.label}
          </button>
          <dl className="cq-kv-grid">
            <div>
              <dt>{fields('fields.employmentStartDate')}</dt>
              <dd>
                {item.employmentStartDate ? formatDay(item.employmentStartDate, locale) : '–'}
              </dd>
            </div>
            <div>
              <dt>{fields('fields.employmentEndDate')}</dt>
              <dd>
                {item.employmentEndDate
                  ? formatDay(item.employmentEndDate, locale)
                  : t('openEnded')}
              </dd>
            </div>
            <div>
              <dt>{fields('fields.sourceSystem')}</dt>
              <dd>{item.sourceSystem}</dd>
            </div>
            {item.openingBalanceHours !== null ? (
              <div>
                <dt>{fields('fields.employmentOpeningHours')}</dt>
                <dd>{formatHours(item.openingBalanceHours, true)}</dd>
              </div>
            ) : null}
            {item.openingLeaveYear !== null && item.openingLeaveDays !== null ? (
              <div>
                <dt>{t('openingLeave', { year: String(item.openingLeaveYear) })}</dt>
                <dd>{formatNumber(item.openingLeaveDays, locale)}</dd>
              </div>
            ) : null}
          </dl>
        </li>
      ))}
    </ul>
  );
}
