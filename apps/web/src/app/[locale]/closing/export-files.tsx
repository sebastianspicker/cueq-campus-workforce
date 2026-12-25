'use client';

/** Every file that went to payroll for a month; only the marked ones are valid. */
import type { ClosingPeriod } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeDownload } from '../../../shared/native-hr/use-native-download';
import { formatDateTime } from '../../../shared/time/format';
import { exportFileName } from './export-file-name';
import { unitName } from './unit-table';

export type PeriodFiles = Pick<
  ClosingPeriod,
  'id' | 'organizationUnitId' | 'periodStart' | 'organizationUnitName' | 'exportRuns'
>;

export function ExportFiles({ periods, withUnit }: { periods: PeriodFiles[]; withUnit?: boolean }) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const { download, loading, error } = useNativeDownload();
  return (
    <>
      <StatusBanner error={error} />
      <div className="cq-table-scroll">
        <table className="cq-data-table">
          <thead>
            <tr>
              {withUnit ? <th scope="col">{t('unit')}</th> : null}
              <th scope="col">{t('exportedAt')}</th>
              <th scope="col">{t('format')}</th>
              <th scope="col">{t('rows')}</th>
              <th scope="col">{t('fileState')}</th>
            </tr>
          </thead>
          <tbody>
            {periods.flatMap((period) =>
              period.exportRuns.map((run) => {
                const at = formatDateTime(run.exportedAt, locale);
                const unit = unitName(t, period);
                return (
                  <tr key={run.id}>
                    {withUnit ? <th scope="row">{unit}</th> : null}
                    {withUnit ? <td>{at}</td> : <th scope="row">{at}</th>}
                    <td>
                      {t.has(`formats.${run.format}`) ? t(`formats.${run.format}`) : run.format}
                    </td>
                    <td>{run.recordCount}</td>
                    <td className="cq-state-cell">
                      <StatusBadge
                        status={run.isCurrent ? 'CURRENT' : 'REPLACED'}
                        state={run.isCurrent ? 'done' : 'waiting'}
                        label={t(run.isCurrent ? 'fileValid' : 'fileReplaced')}
                      />
                      <button
                        type="button"
                        className="cq-btn-link"
                        disabled={loading}
                        aria-label={t('downloadOf', { unit, at })}
                        onClick={() =>
                          void download(
                            `/v1/closing-periods/${period.id}/export-runs/${run.id}/artifact`,
                            exportFileName(period, run),
                          )
                        }
                      >
                        {t('download')}
                      </button>
                    </td>
                  </tr>
                );
              }),
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
