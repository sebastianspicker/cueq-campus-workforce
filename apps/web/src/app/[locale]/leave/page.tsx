'use client';

/** Leave balance, new requests and one's own absences for a year; the API decides what is allowed. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { AbsencePageSchema, LeaveBalanceSchema } from '@cueq/contracts';
import { FormField } from '../../../components/FormField';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeCollection,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { berlinToday } from '../../../shared/time/calendar-defaults';
import { AbsenceForm } from './absence-form';
import { AbsenceList } from './absence-list';
import { LeaveBalance } from './leave-balance';

export default function LeavePage() {
  const t = useTranslations('pages.leave');
  const thisYear = Number(berlinToday().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const balance = useNativeResource(`/v1/leave-balance/me?year=${year}`, LeaveBalanceSchema);
  const absences = useNativeCollection(
    `/v1/absences/me?from=${year}-01-01&to=${year}-12-31`,
    AbsencePageSchema,
  );
  const reload = () => Promise.all([balance.load(), absences.load()]);
  return (
    <PageShell
      title={t('title')}
      headerAside={
        <FormField label={t('year')}>
          <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
            {[thisYear + 1, thisYear, thisYear - 1, thisYear - 2].map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </FormField>
      }
    >
      <SectionCard>
        <h2>{t('balance', { year })}</h2>
        {balance.phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
        <StatusBanner error={balance.error} />
        {balance.data ? <LeaveBalance t={t} balance={balance.data} /> : null}
      </SectionCard>
      <AbsenceForm t={t} after={reload} />
      <SectionCard>
        <h2>{t('absences', { year })}</h2>
        {absences.phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
        <StatusBanner error={absences.error} />
        {absences.data ? <AbsenceList t={t} absences={absences.data.items} after={reload} /> : null}
        {absences.data?.nextCursor ? (
          <button
            type="button"
            className="cq-btn-secondary"
            disabled={absences.refreshing}
            onClick={() => void absences.more()}
          >
            {t('more')}
          </button>
        ) : null}
      </SectionCard>
    </PageShell>
  );
}
