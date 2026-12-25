'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { callOutTimes } from './oncall-model';

export const EMPTY_CALL_OUT = {
  day: '',
  start: '',
  end: '',
  place: '',
  reference: '',
  description: '',
};
export type CallOutDraft = typeof EMPTY_CALL_OUT;
export type CallOutProblem = 'invalidTime' | 'outside' | null;

/** When, where and why: what recording and correcting a call-out both ask. */
export function CallOutFields({
  draft,
  setDraft,
  problem,
  days,
  group,
}: {
  draft: CallOutDraft;
  setDraft: Dispatch<SetStateAction<CallOutDraft>>;
  problem: CallOutProblem;
  days?: { first: string; last: string };
  /** Keeps the radio buttons of several open forms apart. */
  group: string;
}) {
  const t = useTranslations('pages.oncall');
  const times = callOutTimes(draft.day, draft.start, draft.end);
  const field = (name: keyof CallOutDraft) => ({
    value: draft[name],
    onChange: (event: { target: { value: string } }) =>
      setDraft((old) => ({ ...old, [name]: event.target.value })),
  });
  return (
    <>
      <div className="cq-block-row">
        <FormField
          label={t('callOut.day')}
          error={problem ? t(`callOut.${problem}`) : null}
          required
        >
          <input type="date" required min={days?.first} max={days?.last} {...field('day')} />
        </FormField>
        <FormField label={t('callOut.start')} required>
          <input type="time" required {...field('start')} />
        </FormField>
        <FormField
          label={t('callOut.end')}
          hint={times?.nextDay ? t('callOut.nextDay') : undefined}
          required
        >
          <input type="time" required {...field('end')} />
        </FormField>
      </div>
      <fieldset className="cq-choices">
        <legend>{t('callOut.place')}</legend>
        {['onSite', 'remote'].map((place) => (
          <label key={place} className="cq-checkbox-field">
            <input
              type="radio"
              name={`place-${group}`}
              required
              value={place}
              checked={draft.place === place}
              onChange={() => setDraft((old) => ({ ...old, place }))}
            />
            {t(`callOut.${place}`)}
          </label>
        ))}
      </fieldset>
      <FormField label={t('callOut.reference')} hint={t('callOut.referenceHint')}>
        <input maxLength={200} {...field('reference')} />
      </FormField>
      <FormField label={t('callOut.description')}>
        <textarea rows={2} maxLength={2000} {...field('description')} />
      </FormField>
    </>
  );
}
