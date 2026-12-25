'use client';

/** Time terminals and webhooks: HR reads, administrators change; the API decides. */
import { useTranslations } from 'next-intl';
import { useSessionContext } from '../../../components/AppWorkspace';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { Terminals } from './terminals';
import { UndeliveredEvents } from './undelivered';
import { Webhooks } from './webhooks';

export default function IntegrationsPage() {
  const t = useTranslations('pages.integrations');
  const { profile } = useSessionContext();
  const admin = profile?.role === 'ADMIN';
  return (
    <PageShell title={t('title')} description={t('description')}>
      {admin || profile?.role === 'HR' ? (
        <>
          <Terminals t={t} admin={admin} />
          <Webhooks t={t} admin={admin} />
          <UndeliveredEvents t={t} admin={admin} />
        </>
      ) : (
        <SectionCard>
          <p>{t('noAccess')}</p>
        </SectionCard>
      )}
    </PageShell>
  );
}
