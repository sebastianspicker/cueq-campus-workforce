'use client';

/** The tasks the signed-in person is responsible for, earliest due date first. */
import { useState } from 'react';
import { LifecycleTaskInboxPageSchema } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { TaskCard } from './task-card';

export default function TasksPage() {
  const t = useTranslations('pages.tasks');
  const [status, setStatus] = useState<'OPEN' | 'DONE'>('OPEN');
  const [done, setDone] = useState<string | null>(null);
  const tasks = useNativeCollection(
    `/v1/lifecycle/tasks/inbox?status=${status}`,
    LifecycleTaskInboxPageSchema,
  );
  return (
    <PageShell
      title={t('title')}
      description={t('description')}
      headerAside={
        <FormField label={t('show')}>
          <select value={status} onChange={(event) => setStatus(event.target.value as 'OPEN')}>
            <option value="OPEN">{t('open')}</option>
            <option value="DONE">{t('done')}</option>
          </select>
        </FormField>
      }
    >
      <StatusBanner message={done} />
      <ResourceSection
        title={t(status === 'OPEN' ? 'open' : 'done')}
        resource={tasks}
        empty={!tasks.data?.items.length && t(status === 'OPEN' ? 'noOpen' : 'noDone')}
      >
        <ul className="cq-list-stack">
          {tasks.data?.items.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              personName={task.personName}
              waitingFor={task.blockedByTitles}
              after={tasks.load}
              announce={setDone}
            />
          ))}
        </ul>
      </ResourceSection>
    </PageShell>
  );
}
