import Link from 'next/link';
import type { LeaveBalance, WeekPlan } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useTranslations as useMessages } from 'next-intl';
import {
  formatDay,
  formatDayMonth,
  formatDayRange,
  formatHours,
  formatNumber,
  formatTime,
  formatWeekday,
} from '../../../shared/time/format';
import { correctionPath } from '../bookings/correction-link';

type TranslationFn = ReturnType<typeof useTranslations>;

export function WeekAccounts({
  t,
  locale,
  plan,
  leave,
}: {
  t: TranslationFn;
  locale: string;
  plan: WeekPlan;
  leave: LeaveBalance | null;
}) {
  return (
    <section>
      <h2>{t('accountsTitle')}</h2>
      <table className="cq-account-table">
        <tbody>
          <tr>
            <th scope="row">
              {t('balance')}
              <small>
                {plan.balance
                  ? t('balanceThrough', { date: formatDay(plan.balance.through, locale) })
                  : t('balanceNone')}
              </small>
            </th>
            <td>{plan.balance ? formatHours(plan.balance.hours, true) : t('noValue')}</td>
          </tr>
          <tr>
            <th scope="row">
              {t('leave', { year: leave?.year ?? plan.today.slice(0, 4) })}
              <small>
                {leave
                  ? t('leaveEntitlement', { days: formatNumber(leave.entitlement, locale) })
                  : t('leaveNone')}
              </small>
            </th>
            <td>
              {leave ? t('days', { days: formatNumber(leave.available, locale) }) : t('noValue')}
            </td>
          </tr>
          {leave && leave.carriedOverRemaining > 0 ? (
            <tr>
              <th scope="row">
                {t('carriedOver', { year: leave.year - 1 })}
                <small>
                  {t('carriedOverUntil', { date: formatDay(leave.carryOverDeadline, locale) })}
                </small>
              </th>
              <td>{t('days', { days: formatNumber(leave.carriedOverRemaining, locale) })}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

/** What waits for the employee first, then what waits for somebody else. */
export function WeekOpenItems({
  t,
  locale,
  plan,
}: {
  t: TranslationFn;
  locale: string;
  plan: WeekPlan;
}) {
  const status = useMessages('app.status');
  const runningId = plan.running?.endable ? plan.running.id : null;
  const missing = new Map(
    plan.days.flatMap((day) =>
      day.bookings
        .filter((booking) => !booking.endTime && booking.id !== runningId)
        .map((booking) => [booking.id, booking] as const),
    ),
  );
  if (plan.running && !plan.running.endable) missing.set(plan.running.id, plan.running);

  const requests = new Map<
    string,
    { absence: NonNullable<WeekPlan['days'][number]['absence']>; from: string; to: string }
  >();
  for (const { absence, date } of plan.days) {
    if (absence?.status !== 'REQUESTED') continue;
    const known = requests.get(absence.id);
    requests.set(absence.id, { absence, from: known?.from ?? date, to: date });
  }

  return (
    <section>
      <h2>{t('openTitle')}</h2>
      {missing.size + requests.size === 0 ? <p>{t('openNone')}</p> : null}
      <ul className="cq-open-list">
        {[...missing.values()].map((booking) => (
          <li key={booking.id}>
            <div>
              <Link href={correctionPath(locale, booking.id)}>
                {t('openEnd', { day: formatWeekday(booking.startTime, locale) })}
              </Link>
              <small>
                {t('openEndHint', {
                  date: formatDayMonth(booking.startTime, locale),
                  time: formatTime(booking.startTime, locale),
                })}
              </small>
            </div>
            <span className="cq-badge cq-badge-due">{t('yourTurn')}</span>
          </li>
        ))}
        {[...requests.values()].map(({ absence, from, to }) => (
          <li key={absence.id}>
            <div>
              <Link href={`/${locale}/leave`}>{status(absence.type)}</Link>
              <small>{formatDayRange(from, to, locale)}</small>
            </div>
            <span>
              {absence.waitingFor ? t('waitingFor', { name: absence.waitingFor }) : t('waiting')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
