'use client';

/** Monthly closing: from open bookings to the payroll file, one month at a time. */
import { useState } from 'react';
import { ClosingPeriodListSchema, ClosingPeriodSchema, type UserProfile } from '@cueq/contracts';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatMonth } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';
import { isHr } from './closing-state';
import { CreatePeriods } from './create-periods';
import { PayrollFiles } from './payroll-files';
import { PeriodDetail } from './period-detail';
import { unitName, UnitTable } from './unit-table';

export default function ClosingPage() {
  const t = useTranslations('pages.closing');
  const profile = useOptionalSessionContext()?.profile;
  const linkedId = useSearchParams().get('period');
  if (!profile) return null;
  if (profile.role === 'PAYROLL')
    return (
      <PageShell title={t('filesTitle')} description={t('payrollDescription')}>
        <PayrollFiles />
      </PageShell>
    );
  return (
    <PageShell title={t('title')} description={t('description')}>
      {linkedId ? (
        <LinkedPeriod key={linkedId} id={linkedId} profile={profile} />
      ) : (
        <Month profile={profile} initialMonth={berlinMonth(new Date(), -1)} />
      )}
    </PageShell>
  );
}

/** A link names only the period, so its month has to be looked up first. */
function LinkedPeriod({ id, profile }: { id: string; profile: UserProfile }) {
  const t = useTranslations('pages.closing');
  const { data, phase, error } = useNativeResource(
    `/v1/closing-periods/${encodeURIComponent(id)}`,
    ClosingPeriodSchema,
  );
  if (phase === 'loading') return <LoadingSpinner label={t('loading')} />;
  return (
    <>
      <StatusBanner error={data ? null : error} />
      <Month
        profile={profile}
        initialMonth={data?.periodStart.slice(0, 7) ?? berlinMonth(new Date(), -1)}
        initialId={data?.id}
      />
    </>
  );
}

function Month({
  profile,
  initialMonth,
  initialId = null,
}: {
  profile: UserProfile;
  initialMonth: string;
  initialId?: string | null;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const [month, setMonth] = useState(initialMonth);
  const [selectedId, setSelectedId] = useState(initialId);
  const [message, setMessage] = useState<string | null>(null);
  const list = useNativeResource(
    `/v1/closing-periods?from=${month}&to=${month}`,
    ClosingPeriodListSchema,
  );
  const periods = [...(list.data ?? [])].sort((a, b) =>
    unitName(t, a).localeCompare(unitName(t, b), 'de'),
  );
  // With a single month to look at there is nothing to choose.
  const selected =
    periods.find(({ id }) => id === selectedId) ?? (periods.length === 1 ? periods[0] : undefined);

  /** The month is loaded first, so that the message never stands beside the old state. */
  async function done(text: string) {
    setMessage(null);
    await list.load();
    setMessage(text);
  }

  return (
    <>
      <div className="cq-toolbar">
        <MonthField
          label={t('month')}
          value={month}
          onChange={(next) => {
            setMonth(next);
            setSelectedId(null);
            setMessage(null);
          }}
        />
        {isHr(profile) && list.phase === 'ready' ? (
          <CreatePeriods key={month} month={month} existing={periods} onDone={done} />
        ) : null}
      </div>
      <StatusBanner message={message} error={list.error} />
      {list.phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      {list.phase === 'ready' && !periods.length ? (
        <p>{t(isHr(profile) ? 'noneYet' : 'noneForLead', { month: formatMonth(month, locale) })}</p>
      ) : null}
      {periods.length > 1 ? (
        <UnitTable
          periods={periods}
          viewer={profile}
          selectedId={selected?.id ?? null}
          onSelect={(id) => {
            setSelectedId(id);
            setMessage(null);
          }}
        />
      ) : null}
      {selected ? (
        <PeriodDetail
          key={selected.id}
          period={selected}
          viewer={profile}
          focus={selected.id === selectedId}
          onDone={done}
        />
      ) : null}
    </>
  );
}
