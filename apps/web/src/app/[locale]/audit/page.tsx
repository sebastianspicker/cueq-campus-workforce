'use client';

/** Who changed what and when; the API decides which entries a role may see. */
import { useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { AuditFilterForm } from './audit-filter-form';
import { AuditTable } from './audit-table';
import { useAudit } from './use-audit';

export default function AuditPage() {
  const t = useTranslations('pages.audit');
  const audit = useAudit(t);

  return (
    <PageShell title={t('title')} description={t('description')}>
      <AuditFilterForm
        key={JSON.stringify(audit.filter)}
        t={t}
        filter={audit.filter}
        loading={audit.loading}
        onSubmit={audit.setFilter}
      />
      <StatusBanner error={audit.error} />
      {audit.summary ? (
        <dl className="cq-kv-grid">
          <div>
            <dt>{t('entries')}</dt>
            <dd>{audit.summary.totals.entries}</dd>
          </div>
          <div>
            <dt>{t('people')}</dt>
            <dd>{audit.summary.totals.uniqueActors}</dd>
          </div>
          <div>
            <dt>{t('reports')}</dt>
            <dd>{audit.summary.totals.reportAccesses}</dd>
          </div>
          <div>
            <dt>{t('exports')}</dt>
            <dd>{audit.summary.totals.exportsTriggered}</dd>
          </div>
          <div>
            <dt>{t('blocked')}</dt>
            <dd>{audit.summary.totals.lockBlocks}</dd>
          </div>
        </dl>
      ) : null}
      {audit.items ? (
        <AuditTable t={t} items={audit.items} onFilter={audit.narrow} />
      ) : audit.error ? null : (
        <LoadingSpinner label={t('loading')} />
      )}
      {audit.hasMore ? (
        <button
          type="button"
          className="cq-btn-secondary"
          disabled={audit.loading}
          onClick={() => void audit.loadMore()}
        >
          {t('older')}
        </button>
      ) : null}
    </PageShell>
  );
}
