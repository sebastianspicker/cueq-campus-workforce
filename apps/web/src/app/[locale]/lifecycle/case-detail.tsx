'use client';

import { useState } from 'react';
import { LifecycleInstanceDetailSchema, LifecycleInstanceSchema } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { useFocusOnOpen } from '../../../components/use-focus-on-open';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { TaskCard } from '../tasks/task-card';

type TranslationFn = ReturnType<typeof useTranslations>;

export function CaseDetail({
  t,
  instanceId,
  after,
}: {
  t: TranslationFn;
  instanceId: string;
  after: () => Promise<unknown>;
}) {
  const locale = useLocale();
  const [done, setDone] = useState<string | null>(null);
  const { data, error, load } = useNativeResource(
    `/v1/lifecycle/instances/${instanceId}`,
    LifecycleInstanceDetailSchema,
  );
  const reload = () => Promise.all([load(), after()]);
  if (!data)
    return (
      <SectionCard>
        {error ? <StatusBanner error={error} /> : <LoadingSpinner label={t('loading')} />}
      </SectionCard>
    );
  const open = new Map(
    data.tasks.filter((task) => task.status === 'OPEN').map((task) => [task.key, task.title]),
  );
  const hidden = data.responsibleWithoutAccessNames ?? [];
  return (
    <SectionCard>
      <CaseHeading
        title={t('caseTitle', {
          title: data.snapshot.template.title,
          name: data.personName ?? '',
        })}
      />
      <p>
        {t('caseSummary', {
          day: formatDay(data.baseDate, locale),
          state: t(`caseStates.${data.status}`),
        })}
      </p>
      {hidden.length ? (
        <p className="cq-notice">{t('withoutAccess', { names: hidden.join(', ') })}</p>
      ) : null}
      <StatusBanner message={done} />
      {data.status === 'CANCELLED' ? (
        <ul>
          {data.tasks.map((task) => (
            <li key={task.id}>{task.title}</li>
          ))}
        </ul>
      ) : (
        <ul className="cq-list-stack">
          {data.tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              waitingFor={task.dependsOn.flatMap((key) => open.get(key) ?? [])}
              after={reload}
              announce={setDone}
            />
          ))}
        </ul>
      )}
      {data.status === 'ACTIVE' ? (
        <CancelCase t={t} instanceId={instanceId} name={data.personName ?? ''} after={reload} />
      ) : null}
    </SectionCard>
  );
}

function CaseHeading({ title }: { title: string }) {
  const heading = useFocusOnOpen<HTMLHeadingElement>();
  return (
    <h2 ref={heading} tabIndex={-1}>
      {title}
    </h2>
  );
}

function CancelCase({
  t,
  instanceId,
  name,
  after,
}: {
  t: TranslationFn;
  instanceId: string;
  name: string;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" className="cq-btn-secondary" onClick={() => setAsking(true)}>
        {t('cancelCase')}
      </button>
      <StatusBanner error={mutation.error} message={mutation.message ? t('cancelled') : null} />
      {asking ? (
        <ConfirmDialog
          title={t('cancelTitle', { name })}
          confirmLabel={t('cancelCase')}
          danger
          reason={{ label: t('reason'), minLength: 1 }}
          onClose={() => setAsking(false)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/lifecycle/instances/${instanceId}/cancel`,
              { reason },
              LifecycleInstanceSchema,
              after,
            )
          }
        >
          <p>{t('cancelEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
