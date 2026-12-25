'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { TimeAccount } from '@cueq/contracts';
import { formatDayRange, formatHours } from '../../../shared/time/format';
import { accountDays } from './time-account-draft';

type Row = Pick<
  TimeAccount,
  'periodStart' | 'periodEnd' | 'targetHours' | 'actualHours' | 'balance' | 'overtimeHours'
>;

export function AccountTable<T extends Row>({
  rows,
  actions,
}: {
  rows: T[];
  actions?: { split: (row: T) => void; discard: (row: T) => void };
}) {
  const t = useTranslations('pages.employment');
  const fields = useTranslations('pages.nativeHr');
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('period')}</th>
            <th scope="col">{fields('fields.targetHours')}</th>
            <th scope="col">{fields('fields.actualHours')}</th>
            <th scope="col">{fields('fields.balance')}</th>
            <th scope="col">{fields('fields.overtimeHours')}</th>
            {actions ? (
              <th scope="col">
                <span className="cq-sr-only">{t('actions')}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { first, last } = accountDays(row);
            const period = formatDayRange(first, last, locale);
            return (
              <tr key={row.periodStart}>
                <th scope="row">{period}</th>
                <td>{formatHours(row.targetHours)}</td>
                <td>{formatHours(row.actualHours)}</td>
                <td>{formatHours(row.balance, true)}</td>
                <td>{formatHours(row.overtimeHours)}</td>
                {actions ? (
                  <td>
                    <div className="cq-inline-actions">
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-label={t('splitOf', { period })}
                        onClick={() => actions.split(row)}
                      >
                        {t('splitShort')}
                      </button>
                      <button
                        type="button"
                        className="cq-btn-link"
                        aria-label={t('discardOf', { period })}
                        onClick={() => actions.discard(row)}
                      >
                        {t('discardShort')}
                      </button>
                    </div>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
