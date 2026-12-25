'use client';

/** Who decides requests while an approver is away; HR sees every rule, leads their own. */
import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { useMe } from '../../../shared/native-hr/use-me';
import { Substitutes } from './substitutes';

export default function SubstitutesPage() {
  const t = useTranslations('pages.substitutes');
  const me = useMe();
  const manages = me.role === 'HR' || me.role === 'ADMIN';
  const own = me.role === 'TEAM_LEAD' || me.role === 'SHIFT_PLANNER';
  return (
    <PageShell title={t('title')} description={t('description')}>
      <p>{t('effect')}</p>
      {me.id && (manages || own) ? (
        <Substitutes ownerId={own ? me.id : null} />
      ) : (
        <SectionCard>
          <p>{t('noAccess')}</p>
        </SectionCard>
      )}
    </PageShell>
  );
}
