'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { berlinToday } from '../../../shared/time/calendar-defaults';
import { firstDay, lastDayOf, period, type Substitution } from './substitute-logic';

export type SubstituteAction = 'change' | 'endNow' | 'delete';

const TEXTS = {
  change: ['changeTitle', 'changeEffect'],
  endNow: ['endTitle', 'endEffect'],
  delete: ['deleteTitle', 'deleteEffect'],
} as const;

export function SubstituteDialog({
  entry,
  action,
  who,
  by,
  onClose,
  onConfirm,
}: {
  entry: Substitution;
  action: SubstituteAction;
  who: string;
  by: string;
  onClose: () => void;
  /** Null for deleting. */
  onConfirm: (body: object | null) => unknown;
}) {
  const t = useTranslations('pages.substitutes');
  const before = {
    from: firstDay(entry.activeFrom),
    to: entry.activeTo ? lastDayOf(entry.activeTo) : '',
  };
  const [days, setDays] = useState(before);
  const [title, effect] = TEXTS[action];

  function body() {
    if (action === 'delete') return null;
    if (action === 'endNow') return { activeTo: new Date().toISOString() };
    const next = period(days.from, days.to);
    // An unchanged first day keeps its stored moment.
    return days.from === before.from ? { activeTo: next.activeTo } : next;
  }

  return (
    <ConfirmDialog
      title={t(title, { by })}
      confirmLabel={t(action)}
      danger={action !== 'change'}
      onClose={onClose}
      onConfirm={() => onConfirm(body())}
    >
      <p>{t(effect, { who, by })}</p>
      {action === 'change' ? (
        <>
          <FormField label={t('from')} required>
            <input
              type="date"
              required
              value={days.from}
              onChange={(event) => setDays({ ...days, from: event.target.value })}
            />
          </FormField>
          <FormField label={t('to')} hint={t('toHint')} required>
            <input
              type="date"
              required
              min={days.from > berlinToday() ? days.from : berlinToday()}
              value={days.to}
              onChange={(event) => setDays({ ...days, to: event.target.value })}
            />
          </FormField>
        </>
      ) : null}
    </ConfirmDialog>
  );
}
