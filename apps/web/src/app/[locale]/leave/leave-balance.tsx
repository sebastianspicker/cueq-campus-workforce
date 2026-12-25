import type { LeaveBalance as Balance } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { formatDay, formatNumber } from '../../../shared/time/format';

type TranslationFn = ReturnType<typeof useTranslations>;

/** The sum behind the free days, line by line; lines that are zero are left out. */
export function balanceLines(balance: Balance): Array<[key: string, days: number]> {
  const lines: Array<[string, number]> = [
    ['entitlement', balance.entitlement],
    [balance.carriedOver < 0 ? 'overdrawn' : 'carriedOver', balance.carriedOver],
    ['adjustments', balance.adjustments],
    ['forfeited', -balance.forfeited],
    ['used', -balance.used],
    ['planned', -balance.planned],
    ['requested', -balance.requested],
  ];
  return lines.filter(([key, days]) => key === 'entitlement' || days !== 0);
}

export function LeaveBalance({ t, balance }: { t: TranslationFn; balance: Balance }) {
  const locale = useLocale();
  return (
    <>
      <p className="cq-lead">
        {balance.available < 0
          ? t('overbooked', { days: Math.abs(balance.available) })
          : t('available', { days: balance.available })}
      </p>
      {balance.carriedOverRemaining > 0 ? (
        <p className="cq-notice">
          {t('carryOverExpires', {
            days: balance.carriedOverRemaining,
            before: balance.year - 1,
            date: formatDay(balance.carryOverDeadline, locale),
          })}
        </p>
      ) : null}
      {balance.openingBalanceMissing ? (
        <p className="cq-notice">{t('openingBalanceMissing')}</p>
      ) : null}
      <LeaveSum balance={balance} />
    </>
  );
}

/** "+2" or "−1,5" days. */
export const signedDays = (days: number, locale: string) =>
  `${days > 0 ? '+' : days < 0 ? '−' : ''}${formatNumber(Math.abs(days), locale)}`;

/** The same sum for the person and for HR. */
export function LeaveSum({ balance }: { balance: Balance }) {
  const t = useTranslations('pages.leave');
  const locale = useLocale();
  return (
    <table className="cq-sum">
      <caption className="cq-sr-only">{t('sumCaption', { year: balance.year })}</caption>
      <tbody>
        {balanceLines(balance).map(([key, days]) => (
          <tr key={key}>
            <th scope="row">
              {t(`lines.${key}`, { year: balance.year, before: balance.year - 1 })}
            </th>
            <td>{key === 'entitlement' ? formatNumber(days, locale) : signedDays(days, locale)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">{t('lines.available')}</th>
          <td>
            {balance.available < 0 ? '−' : ''}
            {formatNumber(Math.abs(balance.available), locale)}
          </td>
        </tr>
      </tfoot>
    </table>
  );
}
