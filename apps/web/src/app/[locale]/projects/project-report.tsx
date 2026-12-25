'use client';

import { useState } from 'react';
import { ProjectReportSchema, type Project, type ProjectReport } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeDownload } from '../../../shared/native-hr/use-native-download';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { berlinMonth, monthBounds } from '../../../shared/time/calendar-defaults';
import { formatNumber } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';

type TranslationFn = ReturnType<typeof useTranslations>;

export function ProjectReporting({ t, project }: { t: TranslationFn; project: Project }) {
  const [from, setFrom] = useState(() => berlinMonth(new Date(), -1));
  const [to, setTo] = useState(() => berlinMonth(new Date(), -1));
  const [query, setQuery] = useState<string | null>(null);
  return (
    <SectionCard>
      <h2>{t('report')}</h2>
      <p>{t('reportIntro')}</p>
      <form
        className="cq-inline-actions"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(
            new URLSearchParams({
              from: monthBounds(from).first,
              to: monthBounds(to).last,
            }).toString(),
          );
        }}
      >
        <MonthField label={t('fromMonth')} value={from} onChange={setFrom} />
        <MonthField label={t('toMonth')} value={to} onChange={setTo} />
        <button type="submit" className="cq-btn-secondary" disabled={from > to}>
          {t('showReport')}
        </button>
      </form>
      {from > to ? <p role="alert">{t('monthOrder')}</p> : null}
      {query ? <Result key={query} t={t} project={project} query={query} /> : null}
    </SectionCard>
  );
}

function Result({ t, project, query }: { t: TranslationFn; project: Project; query: string }) {
  const { data, error } = useNativeResource(
    `/v1/projects/${project.id}/report?${query}`,
    ProjectReportSchema,
  );
  const transfer = useNativeDownload();
  if (!data) return error ? <StatusBanner error={error} /> : <p role="status">{t('loading')}</p>;
  return (
    <>
      <ReportTotals t={t} report={data} />
      <button
        type="button"
        className="cq-btn-secondary"
        disabled={transfer.loading}
        onClick={() =>
          void transfer.download(
            `/v1/projects/${project.id}/report.csv?${query}`,
            `${project.code}.csv`,
          )
        }
      >
        {t('download')}
      </button>
      <StatusBanner error={transfer.error} />
    </>
  );
}

function ReportTotals({ t, report }: { t: TranslationFn; report: ProjectReport }) {
  const locale = useLocale();
  const { totals, suppression } = report;
  if (suppression.suppressed || !totals)
    return (
      <p role="status" className="cq-notice">
        {t('withheld', { minimum: suppression.minGroupSize })}
      </p>
    );
  const hours = (value: number | null) =>
    value === null ? t('notShown') : t('hours', { hours: formatNumber(value, locale) });
  return (
    <div role="status">
      <dl className="cq-kv-grid">
        <div>
          <dt>{t('recordedInPeriod')}</dt>
          <dd>{hours(totals.recordedHours)}</dd>
        </div>
        <div>
          <dt>{t('recordedTotal')}</dt>
          <dd>{hours(totals.totalRecordedHours)}</dd>
        </div>
        {totals.budgetHours === null ? null : (
          <>
            <div>
              <dt>{t('budget')}</dt>
              <dd>{hours(totals.budgetHours)}</dd>
            </div>
            <div>
              <dt>{t('remaining')}</dt>
              <dd>{hours(totals.varianceHours)}</dd>
            </div>
          </>
        )}
      </dl>
      {totals.totalRecordedHours === null ? (
        <p>{t('totalWithheld', { minimum: suppression.minGroupSize })}</p>
      ) : null}
    </div>
  );
}
