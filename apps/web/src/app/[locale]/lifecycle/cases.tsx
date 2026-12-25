'use client';

import { useState, type ReactNode } from 'react';
import { LifecycleInstancePageSchema, type LifecycleInstance } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import { useComplete } from '../../../shared/native-hr/use-complete';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { formatDay } from '../../../shared/time/format';
import { CaseDetail } from './case-detail';

type TranslationFn = ReturnType<typeof useTranslations>;

const STATE = { ACTIVE: 'waiting', COMPLETE: 'done', CANCELLED: 'error' } as const;

export function Cases({
  t,
  canStart,
  children,
}: {
  t: TranslationFn;
  canStart: boolean;
  children: (reload: () => Promise<unknown>) => ReactNode;
}) {
  // Only the running ones are loaded completely; there is no end to the finished ones.
  const cases = useNativeCollection(
    '/v1/lifecycle/instances?status=ACTIVE',
    LifecycleInstancePageSchema,
  );
  useComplete(cases);
  const [finished, setFinished] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const shown = casesByPerson(cases.data?.items ?? []);
  return (
    <>
      <ResourceSection
        title={t('runningCases')}
        resource={cases}
        empty={!shown.length && t(canStart ? 'noCases' : 'noRunningCases')}
        toolbar={
          <label className="cq-checkbox-field">
            <input
              type="checkbox"
              checked={finished}
              onChange={(event) => setFinished(event.target.checked)}
            />
            {t('showFinished')}
          </label>
        }
      >
        {shown.length ? (
          <CaseTable t={t} entries={shown} selected={selected} onSelect={setSelected} />
        ) : null}
        {children(cases.load)}
      </ResourceSection>
      {finished ? (
        // A checklist that leaves the running ones is read again here.
        <FinishedCases key={shown.length} t={t} selected={selected} onSelect={setSelected} />
      ) : null}
      {selected ? (
        <CaseDetail key={selected} t={t} instanceId={selected} after={cases.load} />
      ) : null}
    </>
  );
}

type Selection = { selected: string | null; onSelect: (id: string) => void };

function FinishedCases({ t, selected, onSelect }: { t: TranslationFn } & Selection) {
  const cases = useNativeCollection(
    '/v1/lifecycle/instances?status=FINISHED',
    LifecycleInstancePageSchema,
  );
  const shown = casesByPerson(cases.data?.items ?? []);
  return (
    <ResourceSection
      title={t('finishedCases')}
      resource={cases}
      empty={!shown.length && t('noFinishedCases')}
    >
      {shown.length ? (
        <CaseTable t={t} entries={shown} selected={selected} onSelect={onSelect} />
      ) : null}
    </ResourceSection>
  );
}

function CaseTable({
  t,
  entries,
  selected,
  onSelect,
}: { t: TranslationFn; entries: LifecycleInstance[] } & Selection) {
  const locale = useLocale();
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('person')}</th>
            <th scope="col">{t('checklist')}</th>
            <th scope="col">{t('baseDate')}</th>
            <th scope="col">{t('progress')}</th>
            <th scope="col">{t('state')}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <th scope="row">{entry.personName}</th>
              <td>
                <button
                  type="button"
                  className="cq-btn-link"
                  aria-expanded={selected === entry.id}
                  aria-label={t('openCase', {
                    title: entry.snapshot.template.title,
                    name: entry.personName ?? '',
                  })}
                  onClick={() => onSelect(entry.id)}
                >
                  {entry.snapshot.template.title}
                </button>
              </td>
              <td>{formatDay(entry.baseDate, locale)}</td>
              <td>
                {t('tasksDone', {
                  done: entry.tasksDone ?? 0,
                  total: entry.tasksTotal ?? 0,
                })}
              </td>
              <td>
                <StatusBadge
                  status={entry.status}
                  state={STATE[entry.status]}
                  label={t(`caseStates.${entry.status}`)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Keeps the checklists of one person together. */
export function casesByPerson(cases: LifecycleInstance[]): LifecycleInstance[] {
  return [...cases].sort(
    (left, right) =>
      (left.personName ?? '').localeCompare(right.personName ?? '', 'de') ||
      left.baseDate.localeCompare(right.baseDate),
  );
}
