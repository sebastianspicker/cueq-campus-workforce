'use client';

import { useState, type FormEvent } from 'react';
import type { RosterDetail, RosterShiftDetail } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import {
  isoInstantToLocalDateTimeInput,
  localDateTimeInputToIsoInstant,
} from '../../../shared/time/datetime-local';
import { anyAnswer, periodDays, shiftChanges } from './roster-model';

function draftOf(shift?: RosterShiftDetail) {
  return {
    start: shift ? isoInstantToLocalDateTimeInput(shift.startTime) : '',
    end: shift ? isoInstantToLocalDateTimeInput(shift.endTime) : '',
    shiftType: shift?.shiftType ?? '',
    minStaffing: shift ? String(shift.minStaffing) : '',
    reason: '',
  };
}

/** Adds a shift, or changes the one passed in. */
export function ShiftForm({
  roster,
  shift,
  onDone,
  onClose,
}: {
  roster: RosterDetail;
  shift?: RosterShiftDetail;
  onDone: (message: string) => unknown;
  onClose?: () => void;
}) {
  const t = useTranslations('pages.roster');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(() => draftOf(shift));
  const [problem, setProblem] = useState<'invalidTime' | 'endBeforeStart' | null>(null);
  const days = periodDays(roster);
  const title = t(shift ? 'form.editTitle' : 'form.addTitle');
  const field = (name: keyof typeof draft) => ({
    value: draft[name],
    onChange: (event: { target: { value: string } }) =>
      setDraft((old) => ({ ...old, [name]: event.target.value })),
  });
  const refused = (name: string) => (mutation.refused.has(name) ? t('invalidField') : null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const startTime = localDateTimeInputToIsoInstant(draft.start);
    const endTime = localDateTimeInputToIsoInstant(draft.end);
    if (!startTime || !endTime) return setProblem('invalidTime');
    if (Date.parse(endTime) <= Date.parse(startTime)) return setProblem('endBeforeStart');
    setProblem(null);
    const next = {
      startTime,
      endTime,
      shiftType: draft.shiftType.trim(),
      minStaffing: Number(draft.minStaffing),
    };
    const path = `/v1/rosters/${encodeURIComponent(roster.id)}/shifts`;
    const sent = await mutation.send(
      shift ? `${path}/${encodeURIComponent(shift.id)}` : path,
      {
        method: shift ? 'PATCH' : 'POST',
        body: JSON.stringify({
          ...(shift ? shiftChanges(shift, next) : next),
          reason: draft.reason.trim() || undefined,
        }),
      },
      anyAnswer,
    );
    if (sent) await onDone(t(shift ? 'form.saved' : 'form.added'));
  }

  return (
    <form className="cq-form-stack" aria-label={title} onSubmit={submit}>
      <h3>{title}</h3>
      <div className="cq-grid-3">
        <FormField label={t('form.start')} error={refused('startTime')} required>
          <input
            type="datetime-local"
            required
            min={`${days.first}T00:00`}
            max={`${days.last}T23:59`}
            {...field('start')}
          />
        </FormField>
        <FormField
          label={t('form.end')}
          error={problem ? t(`form.${problem}`) : refused('endTime')}
          required
        >
          <input type="datetime-local" required {...field('end')} />
        </FormField>
        <FormField
          label={t('form.name')}
          hint={t('form.nameHint')}
          error={refused('shiftType')}
          required
        >
          <input required maxLength={100} {...field('shiftType')} />
        </FormField>
        <FormField label={t('form.minimum')} error={refused('minStaffing')} required>
          <input type="number" required min={1} max={500} step={1} {...field('minStaffing')} />
        </FormField>
      </div>
      {roster.status === 'PUBLISHED' ? (
        <FormField
          label={t('form.reason')}
          hint={t('reasonHint')}
          error={refused('reason')}
          required
        >
          <textarea required minLength={10} maxLength={1000} rows={2} {...field('reason')} />
        </FormField>
      ) : null}
      <StatusBanner error={mutation.error} />
      <div className="cq-inline-actions">
        <button type="submit" disabled={mutation.loading}>
          {t(shift ? 'form.save' : 'form.add')}
        </button>
        {onClose ? (
          <button type="button" className="cq-btn-secondary" onClick={onClose}>
            {t('cancel')}
          </button>
        ) : null}
      </div>
    </form>
  );
}
