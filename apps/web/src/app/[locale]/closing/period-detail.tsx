'use client';

/** One month of one unit: its way to payroll, the next step, the checks and the files. */
import { ClosingChecklistResponseSchema, type ClosingPeriod } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatMonth } from '../../../shared/time/format';
import { Checks } from './checks';
import {
  approvedCorrection,
  isHr,
  stationsOf,
  stationState,
  type Station,
  type Viewer,
} from './closing-state';
import { Corrections } from './corrections';
import { ExportFiles } from './export-files';
import { NextStepSection } from './next-step';
import { unitName } from './unit-table';

type Translate = ReturnType<typeof useTranslations<'pages.closing'>>;

/** Who did it and when, or what the station waits for. */
function stationNote(t: Translate, period: ClosingPeriod, station: Station, locale: string) {
  const signed = (at: string, name: string | null | undefined) =>
    t('signedBy', { name: name ?? t('unknownPerson'), at: formatDateTime(at, locale) });
  if (stationState(period, station) === 'done') {
    if (station === 'lead' && period.leadApprovedAt)
      return signed(period.leadApprovedAt, period.leadApprovedByName);
    if (station === 'hr' && period.hrApprovedAt)
      return signed(period.hrApprovedAt, period.hrApprovedByName);
    const latest = period.exportRuns[0];
    if (station === 'export' && latest) return formatDateTime(latest.exportedAt, locale);
  }
  return t(`cell.${station}.${stationState(period, station)}`);
}

/** Without the checks nothing can be approved, so a failed load is offered again. */
export function CheckFailed({ error, onReload }: { error: string; onReload: () => void }) {
  const t = useTranslations('pages.nativeHr');
  return (
    <>
      <StatusBanner error={error} />
      <button type="button" className="cq-btn-secondary" onClick={onReload}>
        {t('reload')}
      </button>
    </>
  );
}

export function PeriodDetail({
  period,
  viewer,
  focus,
  onDone,
}: {
  period: ClosingPeriod;
  viewer: Viewer;
  focus: boolean;
  onDone: (text: string) => Promise<unknown>;
}) {
  const t = useTranslations('pages.closing');
  const locale = useLocale();
  const checklist = useNativeResource(
    `/v1/closing-periods/${period.id}/checklist`,
    ClosingChecklistResponseSchema,
  );
  const correction = isHr(viewer) ? approvedCorrection(period) : undefined;
  const done = (text: string) => Promise.all([checklist.load(), onDone(text)]);
  return (
    <article className="cq-detail">
      <DetailHeading as="h2" focus={focus}>
        {unitName(t, period)}, {formatMonth(period.periodStart.slice(0, 7), locale)}
      </DetailHeading>
      <ol className="cq-route" aria-label={t('route')}>
        {stationsOf(period).map((station) => {
          const state = stationState(period, station);
          return (
            <li
              key={station}
              data-state={state}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <strong>{t(`station.${station}`)}</strong>
              <span>{stationNote(t, period, station, locale)}</span>
            </li>
          );
        })}
      </ol>
      {period.leadApprovalOverrideReason ? (
        <p>{t('signedInstead', { reason: period.leadApprovalOverrideReason })}</p>
      ) : null}
      <NextStepSection
        period={period}
        viewer={viewer}
        hasErrors={checklist.refreshing ? null : (checklist.data?.hasErrors ?? null)}
        checkFailed={Boolean(checklist.error) && !checklist.data}
        onDone={done}
      />
      {correction ? <Corrections period={period} workflowId={correction.id} onDone={done} /> : null}
      {checklist.phase === 'loading' ? <LoadingSpinner label={t('checking')} /> : null}
      {checklist.error ? (
        <CheckFailed error={checklist.error} onReload={() => void checklist.load()} />
      ) : null}
      {checklist.data ? (
        <Checks periodId={period.id} items={checklist.data.items} locale={locale} />
      ) : null}
      {period.exportRuns.length ? (
        <section aria-labelledby="files-title">
          <h3 id="files-title">{t('filesTitle')}</h3>
          <ExportFiles periods={[period]} />
        </section>
      ) : null}
    </article>
  );
}
