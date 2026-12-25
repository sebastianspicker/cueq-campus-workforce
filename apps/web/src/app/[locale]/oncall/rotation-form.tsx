'use client';

import { useState, type FormEvent } from 'react';
import type { OnCallRotation } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import {
  isoInstantToLocalDateTimeInput,
  localDateTimeInputToIsoInstant,
} from '../../../shared/time/datetime-local';
import {
  anyAnswer,
  rotationChanges,
  ROTATION_TYPES,
  rotationState,
  type Candidate,
} from './oncall-model';
import { PersonSelect } from './person-select';

function draftOf(rotation?: OnCallRotation) {
  return {
    start: rotation ? isoInstantToLocalDateTimeInput(rotation.startTime) : '',
    end: rotation ? isoInstantToLocalDateTimeInput(rotation.endTime) : '',
    rotationType: rotation?.rotationType ?? '',
    note: rotation?.note ?? '',
  };
}

/** Plans a rotation, or changes the one passed in; a started one can only end earlier. */
export function RotationForm({
  unitId,
  rotation,
  onDone,
  onClose,
}: {
  unitId: string;
  rotation?: OnCallRotation;
  onDone: (message: string) => void;
  onClose?: () => void;
}) {
  const t = useTranslations('pages.oncall');
  const mutation = useNativeMutation();
  const [person, setPerson] = useState<Candidate>();
  const [draft, setDraft] = useState(() => draftOf(rotation));
  const [problem, setProblem] = useState<'invalidTime' | 'endBeforeStart' | null>(null);
  const [opened] = useState(() => new Date().toISOString());
  const started = rotation ? rotationState(rotation, Date.parse(opened)) !== 'upcoming' : false;
  const title = t(rotation ? 'form.changeTitle' : 'form.title');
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
    const next = { startTime, endTime, rotationType: draft.rotationType, note: draft.note.trim() };
    const sent = await mutation.send(
      rotation ? `/v1/oncall/rotations/${encodeURIComponent(rotation.id)}` : '/v1/oncall/rotations',
      {
        method: rotation ? 'PATCH' : 'POST',
        body: JSON.stringify(
          rotation
            ? rotationChanges(rotation, next)
            : {
                ...next,
                note: next.note || undefined,
                personId: person?.personId,
                assignmentId: person?.assignmentId,
                organizationUnitId: unitId,
              },
        ),
      },
      anyAnswer,
    );
    if (!sent) return;
    if (!rotation) {
      setPerson(undefined);
      setDraft(draftOf());
    }
    onDone(t(rotation ? 'form.saved' : 'form.created'));
  }

  return (
    <form className="cq-form-stack" aria-label={title} onSubmit={submit}>
      <h2>{title}</h2>
      {started ? <p>{t('form.onlyEarlier')}</p> : null}
      {rotation ? null : (
        <PersonSelect unitId={unitId} value={person?.assignmentId ?? ''} onChange={setPerson} />
      )}
      <div className="cq-block-row">
        <FormField label={t('form.start')} error={refused('startTime')} required>
          <input type="datetime-local" required disabled={started} {...field('start')} />
        </FormField>
        <FormField
          label={t('form.end')}
          error={problem ? t(`form.${problem}`) : refused('endTime')}
          required
        >
          <input
            type="datetime-local"
            required
            min={started ? isoInstantToLocalDateTimeInput(opened) : undefined}
            max={started && rotation ? isoInstantToLocalDateTimeInput(rotation.endTime) : undefined}
            {...field('end')}
          />
        </FormField>
        <FormField label={t('form.type')} required>
          <select required disabled={started} {...field('rotationType')}>
            <option value="">{t('choose')}</option>
            {ROTATION_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`type.${type}`)}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <FormField label={t('form.note')} error={refused('note')}>
        <textarea rows={2} maxLength={1000} {...field('note')} />
      </FormField>
      <StatusBanner error={mutation.error} />
      <div className="cq-inline-actions">
        <button type="submit" disabled={mutation.loading}>
          {t(rotation ? 'form.save' : 'form.create')}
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
