'use client';

/** The rules HR may change, and the fixed ones for reference; the API authorizes every change. */
import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { ApprovalRules } from './approval-rules';
import { RuleCatalogue } from './rule-catalogue';
import { WorkingTimeLimits } from './working-time-limits';

export default function PolicyAdminPage() {
  const t = useTranslations('pages.policyAdmin');
  return (
    <PageShell title={t('title')} description={t('description')}>
      <WorkingTimeLimits t={t} />
      <ApprovalRules t={t} />
      <RuleCatalogue t={t} />
    </PageShell>
  );
}
