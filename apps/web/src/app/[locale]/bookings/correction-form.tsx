'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Booking } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { TimeTypePicker } from '../../../shared/native-hr/time-type-picker';
import {
  isoInstantToLocalDateTimeInput,
  localDateTimeInputToIsoInstant,
} from '../../../shared/time/datetime-local';
import { formatDay, formatWeekday } from '../../../shared/time/format';
import type { CorrectionInput } from './use-bookings';

type TranslationFn = ReturnType<typeof useTranslations>;

const MIN_REASON = 10;

/** Unchanged values are omitted, so seconds hidden by the input are not rewritten. */
function changedInstant(input: string, original: string | null) {
  if (!input || input === (original ? isoInstantToLocalDateTimeInput(original) : '')) {
    return { valid: true as const, value: undefined };
  }
  const value = localDateTimeInputToIsoInstant(input);
  return value ? { valid: true as const, value } : { valid: false as const, value: undefined };
}

export function CorrectionForm({
  t,
  booking,
  saving,
  onSubmit,
  onCancel,
}: {
  t: TranslationFn;
  booking: Booking;
  saving: boolean;
  onSubmit: (input: CorrectionInput) => Promise<void>;
  onCancel: () => void;
}) {
  const locale = useLocale();
  const heading = useRef<HTMLHeadingElement>(null);
  const [start, setStart] = useState(() => isoInstantToLocalDateTimeInput(booking.startTime));
  // A missing end starts on the booking's own day; only the time is left to fill in.
  const [end, setEnd] = useState(() =>
    booking.endTime ? isoInstantToLocalDateTimeInput(booking.endTime) : '',
  );
  const [timeTypeId, setTimeTypeId] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => heading.current?.focus(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const nextStart = changedInstant(start, booking.startTime);
    const nextEnd = changedInstant(end, booking.endTime);
    const next: Record<string, string> = {};
    if (!nextStart.valid) next.start = t('invalidDateTime');
    if (!nextEnd.valid) next.end = t('invalidDateTime');
    else if (!end) next.end = t('endRequired');
    if (reason.trim().length < MIN_REASON) next.reason = t('reasonTooShort');
    if (!Object.keys(next).length && !nextStart.value && !nextEnd.value && !timeTypeId) {
      next.start = t('nothingChanged');
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    await onSubmit({
      startTime: nextStart.value,
      endTime: nextEnd.value,
      timeTypeId: timeTypeId || undefined,
      reason: reason.trim(),
    });
  }

  return (
    <section aria-labelledby="correction-title">
      <h2 id="correction-title" ref={heading} tabIndex={-1}>
        {t('correctionTitle', {
          weekday: formatWeekday(booking.startTime, locale),
          day: formatDay(booking.startTime, locale),
        })}
      </h2>
      <form noValidate onSubmit={(event) => void submit(event)}>
        <div className="cq-grid-2">
          <FormField label={t('newStart')} error={errors.start}>
            <input
              type="datetime-local"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </FormField>
          <FormField label={t('newEnd')} required error={errors.end}>
            <input
              type="datetime-local"
              value={end}
              min={start}
              onChange={(event) => setEnd(event.target.value)}
            />
          </FormField>
          <TimeTypePicker
            label={t('newTimeType')}
            emptyLabel={t('keepTimeType')}
            value={timeTypeId}
            onChange={setTimeTypeId}
          />
          <FormField label={t('reason')} required error={errors.reason} hint={t('reasonHint')}>
            <textarea
              rows={2}
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
        </div>
        <div className="cq-inline-actions cq-space-top-sm">
          <button type="submit" disabled={saving}>
            {t('sendCorrection')}
          </button>
          <button type="button" className="cq-btn-ghost" onClick={onCancel}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </section>
  );
}
