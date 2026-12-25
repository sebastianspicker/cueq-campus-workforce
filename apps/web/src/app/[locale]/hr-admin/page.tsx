'use client';

import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { useMe } from '../../../shared/native-hr/use-me';
import { CapabilityGrants } from './capability-grants';
import { DefaultRights } from './default-rights';
import { HrSources } from './sources';

export default function HrAdminPage() {
  const t = useTranslations('pages.hrAdmin');
  const me = useMe();
  const grants = me.role === 'ADMIN';
  const sources = me.can('hr.reconcile');
  return (
    <PageShell title={t('title')} description={t('description')}>
      {grants || sources ? null : <p className="cq-notice">{t('nothing')}</p>}
      {sources ? <HrSources /> : null}
      {grants ? (
        <>
          <CapabilityGrants />
          <DefaultRights />
        </>
      ) : null}
    </PageShell>
  );
}
