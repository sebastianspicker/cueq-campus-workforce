'use client';

/** Who is away in a month; the API decides whose absences and which details one may see. */
import { useState } from 'react';
import { TeamCalendarEntrySchema } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth, berlinToday, monthBounds } from '../../../shared/time/calendar-defaults';
import { MonthField } from '../../../shared/time/month-field';
import { MonthBoard } from './month-board';
import { monthRows } from './month-rows';

const EntriesSchema = TeamCalendarEntrySchema.array();

export default function TeamCalendarPage() {
  const t = useTranslations('pages.teamCalendar');
  const [month, setMonth] = useState(() => berlinMonth());
  const { first, last } = monthBounds(month);
  const { data, phase, error } = useNativeResource(
    `/v1/calendar/team?start=${first}&end=${last}`,
    EntriesSchema,
  );
  return (
    <PageShell
      title={t('title')}
      headerAside={<MonthField label={t('month')} value={month} onChange={setMonth} />}
    >
      {phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      <StatusBanner error={error} />
      {data?.length === 0 ? <p>{t('nobody')}</p> : null}
      {data?.length ? (
        <MonthBoard t={t} month={month} rows={monthRows(data, first, last)} today={berlinToday()} />
      ) : null}
    </PageShell>
  );
}
