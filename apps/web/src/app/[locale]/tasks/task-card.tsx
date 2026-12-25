'use client';

import { useState } from 'react';
import {
  LifecycleTaskHistoryPageSchema,
  LifecycleTaskSchema,
  type LifecycleTask,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime, formatDay } from '../../../shared/time/format';
import { isOverdue } from './task-logic';

export function TaskCard({
  task,
  personName,
  waitingFor = [],
  after,
  announce,
}: {
  task: LifecycleTask;
  /** Whom the task is about; left out where the page already says it. */
  personName?: string;
  /** Titles of the tasks that have to be finished first. */
  waitingFor?: string[];
  after: () => Promise<unknown>;
  /** Shows what was done outside the card, which leaves an open list once it is done. */
  announce: (text: string) => void;
}) {
  return (
    <li className="cq-list-item">
      <h3>{task.title}</h3>
      <TaskFacts task={task} personName={personName} waitingFor={waitingFor} />
      <TaskActions task={task} blocked={waitingFor.length > 0} after={after} announce={announce} />
    </li>
  );
}

function TaskFacts({
  task,
  personName,
  waitingFor,
}: {
  task: LifecycleTask;
  personName?: string;
  waitingFor: string[];
}) {
  const t = useTranslations('pages.tasks');
  const locale = useLocale();
  const late = isOverdue(task);
  return (
    <>
      {personName ? <p>{t('about', { name: personName })}</p> : null}
      <p className={late ? 'cq-overdue' : undefined}>
        {t(late ? 'overdueSince' : 'dueOn', { day: formatDay(task.dueDate, locale) })}
      </p>
      {task.description ? <p>{task.description}</p> : null}
      {task.responsibleName ? <p>{t('responsible', { name: task.responsibleName })}</p> : null}
      {task.status === 'DONE' ? <StatusBadge status="COMPLETED" /> : null}
      {waitingFor.length ? <p>{t('waitingFor', { tasks: waitingFor.join(', ') })}</p> : null}
    </>
  );
}

function TaskActions({
  task,
  blocked,
  after,
  announce,
}: {
  task: LifecycleTask;
  blocked: boolean;
  after: () => Promise<unknown>;
  announce: (text: string) => void;
}) {
  const t = useTranslations('pages.tasks');
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  const [history, setHistory] = useState(false);
  const done = task.status === 'DONE';
  const action = done ? 'reopen' : 'complete';
  return (
    <>
      <div className="cq-inline-actions">
        {done || !blocked ? (
          <button
            type="button"
            className={done ? 'cq-btn-secondary' : undefined}
            aria-label={t(`${action}Named`, { title: task.title })}
            disabled={mutation.loading}
            onClick={() => setAsking(true)}
          >
            {t(action)}
          </button>
        ) : null}
        <button
          type="button"
          className="cq-btn-link"
          aria-expanded={history}
          aria-label={t('historyNamed', { title: task.title })}
          onClick={() => setHistory((value) => !value)}
        >
          {t('history')}
        </button>
      </div>
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          title={t(`${action}Title`, { title: task.title })}
          confirmLabel={t(action)}
          reason={{ label: t('note'), minLength: 1, hint: t('noteHint') }}
          onClose={() => setAsking(false)}
          onConfirm={(reason) =>
            mutation.save(
              `/v1/lifecycle/tasks/${task.id}/complete`,
              { status: done ? 'OPEN' : 'DONE', reason },
              LifecycleTaskSchema,
              () => {
                // Worded from the action that was sent; the reload turns the task's state round.
                announce(t(done ? 'reopened' : 'completed', { title: task.title }));
                return after();
              },
            )
          }
        >
          <p>{t(`${action}Effect`)}</p>
        </ConfirmDialog>
      ) : null}
      {history ? <TaskHistory taskId={task.id} /> : null}
    </>
  );
}

function TaskHistory({ taskId }: { taskId: string }) {
  const t = useTranslations('pages.tasks');
  const locale = useLocale();
  const entries = useNativeCollection(
    `/v1/lifecycle/tasks/${taskId}/history`,
    LifecycleTaskHistoryPageSchema,
  );
  if (!entries.data)
    return entries.error ? (
      <StatusBanner error={entries.error} />
    ) : (
      <p role="status">{t('loading')}</p>
    );
  if (!entries.data.items.length) return <p>{t('noHistory')}</p>;
  return (
    <>
      <ul>
        {entries.data.items.map((entry) => (
          <li key={entry.id}>
            {t(entry.action === 'TASK_DONE' ? 'completedBy' : 'reopenedBy', {
              name: entry.actorName ?? '',
              when: formatDateTime(entry.createdAt, locale),
              note: entry.reason,
            })}
          </li>
        ))}
      </ul>
      {entries.data.nextCursor ? (
        <button type="button" className="cq-btn-link" onClick={() => void entries.more()}>
          {t('more')}
        </button>
      ) : null}
    </>
  );
}
