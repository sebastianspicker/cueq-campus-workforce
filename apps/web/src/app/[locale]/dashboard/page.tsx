'use client';

/** Start page: the caller's own week, with coming and going, accounts and what is still open. */
import { useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageTitle } from '../../../components/PageTitle';
import { StatusBanner } from '../../../components/StatusBanner';
import { useWeek } from './use-week';
import { WeekView } from './week-view';

export default function DashboardPage() {
  const t = useTranslations('pages.dashboard');
  const week = useWeek(t);

  if (week.plan) return <WeekView t={t} week={week} plan={week.plan} />;
  return (
    <>
      <PageTitle>{t('title')}</PageTitle>
      <h1>{t('title')}</h1>
      <StatusBanner error={week.error} />
      {week.error ? (
        <button type="button" disabled={week.loading} onClick={() => void week.reload()}>
          {t('retry')}
        </button>
      ) : (
        <LoadingSpinner label={t('loading')} />
      )}
    </>
  );
}
