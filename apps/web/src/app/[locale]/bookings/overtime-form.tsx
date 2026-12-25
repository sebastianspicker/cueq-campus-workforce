'use client';

import { useState, type FormEvent } from 'react';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { berlinMonth, monthBounds } from '../../../shared/time/calendar-defaults';
import { MonthField } from '../../../shared/time/month-field';
import type { OvertimeInput } from './use-bookings';

type TranslationFn = ReturnType<typeof useTranslations>;

const MIN_REASON = 10;

export function OvertimeForm({
  t,
  saving,
  maySupplement,
  onSubmit,
}: {
  t: TranslationFn;
  saving: boolean;
  maySupplement: boolean;
  onSubmit: (input: OvertimeInput) => Promise<boolean>;
}) {
  const [month, setMonth] = useState(() => berlinMonth());
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const [supplement, setSupplement] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = Number(hours);
    const next: Record<string, string> = {};
    if (!(amount > 0)) next.hours = t('hoursRequired');
    if (reason.trim().length < MIN_REASON) next.reason = t('reasonTooShort');
    setErrors(next);
    if (Object.keys(next).length) return;
    const { first, last } = monthBounds(month);
    const sent = await onSubmit({
      periodStart: `${first}T00:00:00.000Z`,
      periodEnd: `${last}T23:59:59.000Z`,
      overtimeHours: amount,
      reason: reason.trim(),
      supplement: supplement || undefined,
    });
    if (sent) {
      setHours('');
      setReason('');
      setSupplement(false);
    }
  }

  return (
    <section aria-labelledby="overtime-title">
      <h2 id="overtime-title">{t('overtimeTitle')}</h2>
      <form className="cq-form-stack" noValidate onSubmit={(event) => void submit(event)}>
        <div className="cq-grid-3">
          <MonthField label={t('month')} value={month} onChange={setMonth} />
          <FormField label={t('hours')} required error={errors.hours}>
            <input
              type="number"
              min="0.25"
              step="0.25"
              inputMode="decimal"
              value={hours}
              onChange={(event) => setHours(event.target.value)}
            />
          </FormField>
        </div>
        <FormField label={t('reason')} required error={errors.reason} hint={t('reasonHint')}>
          <textarea
            rows={2}
            maxLength={1000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
        {maySupplement ? (
          <label className="cq-checkbox-field">
            <input
              type="checkbox"
              checked={supplement}
              onChange={(event) => setSupplement(event.target.checked)}
            />
            {t('supplement')}
          </label>
        ) : null}
        <button type="submit" disabled={saving}>
          {t('sendOvertime')}
        </button>
      </form>
    </section>
  );
}
