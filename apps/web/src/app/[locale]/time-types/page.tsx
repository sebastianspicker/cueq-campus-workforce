'use client';

/** The catalogue of time types; HR and administrators keep it. */
import { useTranslations } from 'next-intl';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { useMe } from '../../../shared/native-hr/use-me';
import { TimeTypeCatalogue } from './catalogue';

export default function TimeTypesPage() {
  const t = useTranslations('pages.timeTypes');
  const me = useMe();
  return (
    <PageShell title={t('title')} description={t('description')}>
      {me.role === 'HR' || me.role === 'ADMIN' ? (
        <TimeTypeCatalogue />
      ) : (
        <SectionCard>
          <p>{t('noAccess')}</p>
        </SectionCard>
      )}
    </PageShell>
  );
}
