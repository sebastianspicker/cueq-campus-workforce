'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { EmploymentReviewItem, SafeApiErrorPayload } from '@cueq/contracts';
import { formatNumber, formatValue } from '../../../shared/time/format';

type Conflicts = NonNullable<SafeApiErrorPayload['conflicts']>;

function span(from: string, to: string | null, locale: string) {
  const first = formatValue(from, locale);
  const last = to ? formatValue(to, locale) : null;
  return last && last !== first ? `${first} – ${last}` : first;
}

/** Records that stand in the way of a refused change. */
export function ConflictList({ records }: { records: Conflicts }) {
  const t = useTranslations('pages.employment');
  const locale = useLocale();
  return (
    <div>
      <h3>{t('conflicts')}</h3>
      <ul>
        {records.map((record) => (
          <li key={record.id}>
            {t.has(`kind.${record.kind}`) ? t(`kind.${record.kind}`) : t('kind.other')}:{' '}
            {span(record.from, record.to, locale)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What HR still has to look at after a term was saved. */
export function ReviewList({ items }: { items: EmploymentReviewItem[] }) {
  const t = useTranslations('pages.employment');
  const rights = useTranslations('pages.hrAdmin');
  const values = useTranslations('pages.nativeHr');
  const locale = useLocale();
  if (!items.length) return null;
  return (
    <div role="status" className="cq-notice">
      <h3>{t('review')}</h3>
      <ul>
        {items.map((item) => (
          <li key={`${item.kind}-${item.id}`}>
            {t(`kind.${item.kind}`)}
            {item.capability ? `: ${rights(`right.${item.capability.replace('.', '_')}`)}` : ''}
            {item.scope ? ` (${values(`values.${item.scope}`)})` : ''}
            {`, ${span(item.from, item.to, locale)}. `}
            {t(`reason.${item.reason}`)}
            {item.previousDays !== null && item.days !== null
              ? ` ${t('daysChanged', {
                  before: formatNumber(item.previousDays, locale),
                  after: formatNumber(item.days, locale),
                })}`
              : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
