'use client';

/** Checklists for joining and leaving: what is running, and what starts them. */
import { useTranslations } from 'next-intl';
import { LifecycleAutomationPageSchema, LifecycleTemplatePageSchema } from '@cueq/contracts';
import { useSessionContext } from '../../../components/AppWorkspace';
import { PageShell } from '../../../components/PageShell';
import { SectionCard } from '../../../components/SectionCard';
import { useComplete } from '../../../shared/native-hr/use-complete';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { Cases } from './cases';
import { Groups } from './groups';
import { Rules } from './rules';
import { StartCase } from './start-case';
import { Templates } from './templates';

export default function LifecyclePage() {
  const t = useTranslations('pages.lifecycle');
  const { profile } = useSessionContext();
  return (
    <PageShell title={t('title')} description={t('description')}>
      {profile?.capabilities.includes('lifecycle.manage') ? (
        <Administration />
      ) : (
        <SectionCard>
          <p>{t('noAccess')}</p>
        </SectionCard>
      )}
    </PageShell>
  );
}

function Administration() {
  const t = useTranslations('pages.lifecycle');
  const templates = useNativeCollection('/v1/lifecycle/templates', LifecycleTemplatePageSchema);
  const rules = useNativeCollection('/v1/lifecycle/automation', LifecycleAutomationPageSchema);
  useComplete(templates);
  // Templates, rules and groups need the right for the whole university; the API refuses others.
  const closed = templates.phase === 'restricted';
  const active = templates.data?.items.filter((template) => template.status === 'ACTIVE') ?? [];
  return (
    <>
      <Cases t={t} canStart={!closed}>
        {(reload) => <StartCase t={t} templates={closed ? null : active} after={reload} />}
      </Cases>
      {closed ? null : (
        <>
          <Templates
            t={t}
            templates={{
              ...templates,
              // Retiring a template switches its rules off.
              load: () => Promise.all([templates.load(), rules.load()]),
            }}
          />
          <Rules t={t} templates={active} rules={rules} />
          <Groups t={t} />
        </>
      )}
    </>
  );
}
