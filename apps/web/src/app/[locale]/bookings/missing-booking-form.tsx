'use client';

/** Asks for a booking somebody forgot; it is written once the request is approved. */
import { useState, type FormEvent } from 'react';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { TimeTypePicker } from '../../../shared/native-hr/time-type-picker';
import { berlinToday } from '../../../shared/time/calendar-defaults';
import { missingBookingRange } from './missing-booking';
import type { MissingBookingInput } from './use-bookings';

type TranslationFn = ReturnType<typeof useTranslations>;

const EMPTY = { day: '', start: '', end: '', timeTypeId: '', reason: '' };

export function MissingBookingForm({
  t,
  saving,
  onSubmit,
}: {
  t: TranslationFn;
  saving: boolean;
  onSubmit: (input: MissingBookingInput) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(EMPTY);
  const [invalid, setInvalid] = useState(false);
  const field = (key: keyof typeof EMPTY) => ({
    value: draft[key],
    onChange: (event: { target: { value: string } }) => {
      setInvalid(false);
      setDraft((old) => ({ ...old, [key]: event.target.value }));
    },
  });
  const overnight = draft.start !== '' && draft.end !== '' && draft.end <= draft.start;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const range = missingBookingRange(draft);
    setInvalid(!range);
    if (!range) return;
    const sent = await onSubmit({
      ...range,
      timeTypeId: draft.timeTypeId,
      reason: draft.reason.trim(),
    });
    if (sent) setDraft(EMPTY);
  }

  return (
    <section aria-labelledby="missing-title">
      <h2 id="missing-title">{t('missingTitle')}</h2>
      <p>{t('missingText')}</p>
      <form className="cq-form-stack" onSubmit={(event) => void submit(event)}>
        <div className="cq-grid-3">
          <FormField label={t('day')} required>
            <input type="date" required max={berlinToday()} {...field('day')} />
          </FormField>
          <FormField label={t('start')} required error={invalid ? t('missingInvalid') : null}>
            <input type="time" required {...field('start')} />
          </FormField>
          <FormField label={t('end')} required hint={overnight ? t('endsNextDay') : undefined}>
            <input type="time" required {...field('end')} />
          </FormField>
          <TimeTypePicker
            label={t('timeType')}
            required
            value={draft.timeTypeId}
            onChange={(timeTypeId) => setDraft((old) => ({ ...old, timeTypeId }))}
          />
        </div>
        <FormField label={t('reason')} required hint={t('reasonHint')}>
          <textarea rows={2} required minLength={10} maxLength={1000} {...field('reason')} />
        </FormField>
        <button type="submit" disabled={saving}>
          {t('sendMissing')}
        </button>
      </form>
    </section>
  );
}
