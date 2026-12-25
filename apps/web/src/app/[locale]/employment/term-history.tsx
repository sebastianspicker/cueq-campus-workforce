'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { NamedEmploymentTerm } from '@cueq/contracts';
import { lastDay } from '../../../shared/time/days';
import { formatDay, formatNumber, formatWeekday } from '../../../shared/time/format';
import { ExemptTerm } from './exempt-term';

/** Past terms stay as they were recorded. */
export function canBeExempted(
  term: Pick<NamedEmploymentTerm, 'recordsTime' | 'effectiveTo'>,
  now = new Date(),
) {
  return term.recordsTime && (!term.effectiveTo || new Date(term.effectiveTo) > now);
}

export function TermHistory({
  terms,
  onExempted,
}: {
  terms: NamedEmploymentTerm[];
  /** Set when the reader may exempt a term from recording. */
  onExempted?: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.employment');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const hours = (value: number | null) => (value === null ? '–' : formatNumber(value, locale));
  return (
    <ul className="cq-list-stack">
      {terms.map((term) => {
        const rows: Array<[string, string]> = [
          [fields('fields.organizationUnitId'), term.organizationUnitName ?? '–'],
          [fields('fields.supervisorId'), term.supervisorName ?? '–'],
          [fields('fields.weeklyHours'), hours(term.weeklyHours)],
          [fields('fields.dailyTargetHours'), hours(term.dailyTargetHours)],
          [
            fields('fields.employmentWorkingDays'),
            term.workingDays
              .map((day) => formatWeekday(`2026-03-0${day + 1}`, locale, true))
              .join(', '),
          ],
          [fields('fields.employmentGroupId'), term.employmentGroupName ?? '–'],
          [fields('fields.holidayCalendarId'), term.holidayCalendarName ?? '–'],
          [fields('fields.employmentWorkTimeModel'), term.workTimeModelName ?? '–'],
          [
            fields('fields.employmentRecordsTime'),
            fields(term.recordsTime ? 'values.true' : 'values.false'),
          ],
        ];
        const from = term.effectiveFrom ? formatDay(term.effectiveFrom, locale) : t('beginning');
        return (
          <li key={term.id} className="cq-list-item">
            <h3>
              {term.effectiveTo
                ? t('fromTo', { from, to: formatDay(lastDay(term.effectiveTo), locale) })
                : t('since', { from })}
            </h3>
            <dl className="cq-kv-grid">
              {rows.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {onExempted && canBeExempted(term) ? (
              <ExemptTerm termId={term.id} after={onExempted} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
