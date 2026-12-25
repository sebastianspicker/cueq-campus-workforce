'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useApiContext } from '../../../platform/http/api-context';
import { formatDay, formatDayRange } from '../../../shared/time/format';
import { SubstituteDialog, type SubstituteAction } from './substitute-dialog';
import { firstDay, lastDayOf, type Substitution } from './substitute-logic';

const ACTIONS: Record<Substitution['state'], SubstituteAction[]> = {
  running: ['change', 'endNow'],
  planned: ['change', 'delete'],
  ended: [],
  off: [],
};
const DONE = { change: 'changedDone', endNow: 'endedDone', delete: 'deletedDone' } as const;
const BADGE = { running: 'done', planned: 'waiting', ended: 'waiting', off: 'waiting' } as const;

export function SubstituteList({
  entries,
  reload,
}: {
  entries: Substitution[];
  reload: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.substitutes');
  const locale = useLocale();
  const { apiRequest } = useApiContext();
  const [asking, setAsking] = useState<{ entry: Substitution; action: SubstituteAction } | null>(
    null,
  );
  const [outcome, setOutcome] = useState<{ message?: string; error?: string }>({});

  const days = (entry: Substitution) =>
    entry.activeTo
      ? formatDayRange(firstDay(entry.activeFrom), lastDayOf(entry.activeTo), locale)
      : t('openEnded', { from: formatDay(firstDay(entry.activeFrom), locale) });
  const name = (value: string | null) => value ?? t('unknownPerson');

  /** One request per rule of the entry; a failure stops and the list shows what is left. */
  async function apply(action: SubstituteAction, ids: string[], body: object | null) {
    setOutcome({});
    try {
      for (const id of ids) {
        await apiRequest(
          `/v1/workflows/delegations/${id}`,
          { parse: (answer: unknown) => answer },
          action === 'delete'
            ? { method: 'DELETE' }
            : { method: 'PATCH', body: JSON.stringify(body) },
        );
      }
      setOutcome({ message: t(DONE[action]) });
    } catch (cause) {
      setOutcome({ error: cause instanceof Error ? cause.message : t('peopleFailed') });
    }
    await reload();
  }

  return (
    <>
      <StatusBanner error={outcome.error} message={outcome.message} />
      {entries.length ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('who')}</th>
                <th scope="col">{t('by')}</th>
                <th scope="col">{t('kinds')}</th>
                <th scope="col">{t('days')}</th>
                <th scope="col">{t('state')}</th>
                <th scope="col">{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.key}>
                  <th scope="row">{name(entry.who)}</th>
                  <td>{name(entry.by)}</td>
                  <td>
                    {entry.kinds
                      ? entry.kinds.map((kind) => t(`kind.${kind}`)).join(', ')
                      : t('allKinds')}
                  </td>
                  <td>{days(entry)}</td>
                  <td>
                    <StatusBadge
                      status={entry.state}
                      state={BADGE[entry.state]}
                      label={t(entry.state)}
                    />
                  </td>
                  <td>
                    <div className="cq-inline-actions">
                      {ACTIONS[entry.state].map((action) => (
                        <button
                          key={action}
                          type="button"
                          className="cq-btn-link"
                          aria-label={t('namedAction', {
                            action: t(action),
                            who: name(entry.who),
                            by: name(entry.by),
                            days: days(entry),
                          })}
                          onClick={() => setAsking({ entry, action })}
                        >
                          {t(action)}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {asking ? (
        <SubstituteDialog
          {...asking}
          who={name(asking.entry.who)}
          by={name(asking.entry.by)}
          onClose={() => setAsking(null)}
          onConfirm={(body) => apply(asking.action, asking.entry.ids, body)}
        />
      ) : null}
    </>
  );
}
