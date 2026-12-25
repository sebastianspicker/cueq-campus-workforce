'use client';

/** Summaries for whole months. Every report is loaded on request only, because each access is logged. */
import { useState, type FormEvent } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useSessionContext } from '../../../components/AppWorkspace';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { OrganizationPicker } from '../../../shared/native-hr/organization-picker';
import { berlinMonth } from '../../../shared/time/calendar-defaults';
import { formatMonth } from '../../../shared/time/format';
import { MonthField } from '../../../shared/time/month-field';
import { reportQuery, type ReportRange } from './report-access';
import { ReportResults } from './report-results';

export default function ReportsPage() {
  const t = useTranslations('pages.reports');
  const locale = useLocale();
  const { profile } = useSessionContext();
  const [range, setRange] = useState<ReportRange>(() => ({
    from: berlinMonth(new Date(), -1),
    to: berlinMonth(new Date(), -1),
    unitId: '',
    unitName: '',
  }));
  const [shown, setShown] = useState<ReportRange | null>(null);
  const backwards = range.from > range.to;

  function submit(event: FormEvent) {
    event.preventDefault();
    setShown(range);
  }

  return (
    <PageShell title={t('title')} description={t('description')}>
      <SectionCard>
        <form onSubmit={submit}>
          <div className="cq-grid-3">
            <MonthField
              label={t('from')}
              value={range.from}
              onChange={(from) => setRange((old) => ({ ...old, from }))}
            />
            <MonthField
              label={t('to')}
              value={range.to}
              onChange={(to) => setRange((old) => ({ ...old, to }))}
            />
            {profile?.role === 'TEAM_LEAD' ? null : (
              <OrganizationPicker
                idEntry
                value={range.unitId}
                emptyLabel={t('ownUnit')}
                onChange={(unitId, unitName) => setRange((old) => ({ ...old, unitId, unitName }))}
              />
            )}
          </div>
          <div className="cq-inline-actions cq-space-top-sm">
            <button type="submit" disabled={backwards}>
              {t('show')}
            </button>
            {backwards ? <p className="cq-form-error">{t('backwards')}</p> : null}
          </div>
        </form>
      </SectionCard>
      {shown ? (
        <section aria-labelledby="report-range">
          <h2 id="report-range">
            {t('rangeOf', {
              unit: shown.unitName || t('ownUnit'),
              range:
                shown.from === shown.to
                  ? formatMonth(shown.from, locale)
                  : t('months', {
                      from: formatMonth(shown.from, locale),
                      to: formatMonth(shown.to, locale),
                    }),
            })}
          </h2>
          <ReportResults key={reportQuery(shown)} t={t} range={shown} role={profile?.role} />
        </section>
      ) : null}
    </PageShell>
  );
}
