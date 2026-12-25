'use client';

import type { ReactNode } from 'react';
import {
  ClosingCompletionReportSchema,
  ComplianceSummaryReportSchema,
  OeOvertimeReportSchema,
  TeamAbsenceReportSchema,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import type { ApiResponseSchema } from '../../../platform/http/api-client';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import {
  formatDateTime,
  formatHours,
  formatNumber,
  formatPercent,
} from '../../../shared/time/format';
import { canSeeOversight, canSeeOvertime, reportQuery, type ReportRange } from './report-access';

type TranslationFn = ReturnType<typeof useTranslations>;

/** One report, loaded on its own: a failing one does not take the others with it. */
function ReportCard<T>({
  t,
  title,
  wide = false,
  path,
  schema,
  children,
}: {
  t: TranslationFn;
  title: string;
  wide?: boolean;
  path: string;
  schema: ApiResponseSchema<T>;
  children: (report: T) => ReactNode;
}) {
  const { data, phase, error, load } = useNativeResource(path, schema);
  return (
    <SectionCard className={wide ? 'cq-full-span' : undefined}>
      <h3>{title}</h3>
      {phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      <StatusBanner error={error} />
      {data ? children(data) : null}
      {error ? (
        <button type="button" className="cq-btn-secondary" onClick={() => void load()}>
          {t('retry')}
        </button>
      ) : null}
    </SectionCard>
  );
}

function Facts({ facts }: { facts: Array<[label: string, value: ReactNode]> }) {
  return (
    <dl className="cq-kv-grid">
      {facts.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ReportResults({
  t,
  range,
  role,
}: {
  t: TranslationFn;
  range: ReportRange;
  role: string | undefined;
}) {
  const locale = useLocale();
  const tKind = useTranslations('app.status');
  const query = reportQuery(range);
  return (
    <div className="cq-report-grid">
      <ReportCard
        t={t}
        title={t('absence')}
        path={`/v1/reports/team-absence?${query}`}
        schema={TeamAbsenceReportSchema}
      >
        {(report) =>
          report.totals ? (
            <>
              <div className="cq-table-scroll">
                <table className="cq-data-table">
                  <caption>
                    {t('absenceBasis', { count: report.suppression.population ?? 0 })}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('kind')}</th>
                      <th scope="col">{t('requests')}</th>
                      <th scope="col">{t('days')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.buckets.map((bucket) => (
                      <tr key={bucket.type}>
                        <th scope="row">
                          {bucket.type === 'OTHER'
                            ? t('otherKinds')
                            : tKind.has(bucket.type)
                              ? tKind(bucket.type)
                              : bucket.type}
                        </th>
                        <td>{formatNumber(bucket.requests, locale)}</td>
                        <td>{formatNumber(bucket.days, locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('total')}</th>
                      <td>{formatNumber(report.totals.requests, locale)}</td>
                      <td>{formatNumber(report.totals.days, locale)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {range.from === range.to ? null : <p>{t('countedPerMonth')}</p>}
            </>
          ) : (
            <p>{t('withheld', { count: report.suppression.minGroupSize })}</p>
          )
        }
      </ReportCard>
      {canSeeOvertime(role) ? (
        <ReportCard
          t={t}
          title={t('overtime')}
          path={`/v1/reports/oe-overtime?${query}`}
          schema={OeOvertimeReportSchema}
        >
          {(report) =>
            report.suppression.suppressed ? (
              <p>{t('withheldOvertime', { count: report.suppression.minGroupSize })}</p>
            ) : (
              <Facts
                facts={[
                  [t('people'), formatNumber(report.totals.people, locale)],
                  [t('overtimeHours'), formatHours(report.totals.totalOvertimeHours)],
                  [t('balance'), formatHours(report.totals.totalBalanceHours, true)],
                  [t('averageBalance'), formatHours(report.totals.avgBalanceHours, true)],
                ]}
              />
            )
          }
        </ReportCard>
      ) : null}
      <ReportCard
        t={t}
        title={range.unitId || role === 'TEAM_LEAD' ? t('closing') : t('closingAll')}
        path={`/v1/reports/closing-completion?${query}`}
        schema={ClosingCompletionReportSchema}
      >
        {({ totals }) =>
          totals.periods ? (
            <Facts
              facts={[
                [t('open'), totals.open],
                [t('inReview'), totals.review],
                [t('closed'), totals.closed],
                [t('exported'), totals.exported],
                [t('finished'), formatPercent(totals.completionRate, locale)],
              ]}
            />
          ) : (
            <p>{t('noPeriods')}</p>
          )
        }
      </ReportCard>
      {canSeeOversight(role) ? (
        <ReportCard
          t={t}
          title={t('oversight')}
          wide
          path={`/v1/reports/compliance-summary?${reportQuery({ ...range, unitId: '' })}`}
          schema={ComplianceSummaryReportSchema}
        >
          {({ privacy, closing, payrollExport, operations }) => (
            <Facts
              facts={[
                [t('reportAccesses'), privacy.reportAccesses],
                [t('withheldReports'), privacy.suppressedReportAccesses],
                [t('blocked'), closing.lockBlocks],
                [t('corrections'), closing.postCloseCorrections],
                [t('exportRuns'), payrollExport.runs],
                [t('duplicateExports'), payrollExport.duplicateChecksums],
                [
                  t('lastExport'),
                  payrollExport.lastRunAt
                    ? formatDateTime(payrollExport.lastRunAt, locale)
                    : t('never'),
                ],
                [
                  t('lastBackup'),
                  operations.lastBackupRestoreVerifiedAt
                    ? formatDateTime(operations.lastBackupRestoreVerifiedAt, locale)
                    : t('never'),
                ],
              ]}
            />
          )}
        </ReportCard>
      ) : null}
    </div>
  );
}
