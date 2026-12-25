'use client';

/** What payroll sees of the closing: the files of a month, without the records behind them. */
import { useState } from 'react';
import { ClosingExportListSchema } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatMonth } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';
import { ExportFiles } from './export-files';

export function PayrollFiles() {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const [month, setMonth] = useState(() => berlinMonth(new Date(), -1));
  const { data, phase, error } = useNativeResource(
    `/v1/closing-periods/exports?from=${month}&to=${month}`,
    ClosingExportListSchema,
  );
  return (
    <>
      <MonthField label={t('month')} value={month} onChange={setMonth} />
      <StatusBanner error={error} />
      {phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      {phase === 'ready' && !data?.length ? (
        <p>{t('noFiles', { month: formatMonth(month, locale) })}</p>
      ) : null}
      {data?.length ? (
        <ExportFiles
          withUnit
          periods={data.map(({ closingPeriodId, ...period }) => ({
            ...period,
            id: closingPeriodId,
          }))}
        />
      ) : null}
    </>
  );
}
