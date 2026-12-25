'use client';

import { useState, type FormEvent } from 'react';
import {
  AssignmentOptionPageSchema,
  type RosterDetail,
  type RosterShiftDetail,
} from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { anyAnswer, fullName, shiftLabel } from './roster-model';

export function AssignForm({
  roster,
  shift,
  onDone,
}: {
  roster: RosterDetail;
  shift: RosterShiftDetail;
  onDone: (message: string) => unknown;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const [personId, setPerson] = useState('');
  const members = roster.members.filter(
    (member) => !shift.assignments.some((entry) => entry.personId === member.id),
  );
  const label = t('assign.for', { shift: shiftLabel(t, shift, locale) });
  return (
    <div className="cq-block-row" role="group" aria-label={label}>
      <FormField label={t('assign.person')}>
        <select value={personId} onChange={(event) => setPerson(event.target.value)}>
          <option value="">{t('choose')}</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {fullName(member)}
            </option>
          ))}
        </select>
      </FormField>
      {personId ? (
        <Appointment
          key={personId}
          roster={roster}
          shift={shift}
          personId={personId}
          onDone={(message) => {
            setPerson('');
            return onDone(message);
          }}
        />
      ) : null}
    </div>
  );
}

/** Asks for the appointment only when the person has more than one that fits. */
function Appointment({
  roster,
  shift,
  personId,
  onDone,
}: {
  roster: RosterDetail;
  shift: RosterShiftDetail;
  personId: string;
  onDone: (message: string) => unknown;
}) {
  const t = useTranslations('pages.roster');
  const rosterPath = `/v1/rosters/${encodeURIComponent(roster.id)}`;
  const query = new URLSearchParams({ from: shift.startTime, to: shift.endTime });
  const options = useNativeResource(
    `${rosterPath}/members/${encodeURIComponent(personId)}/assignments?${query.toString()}`,
    AssignmentOptionPageSchema,
  );
  const mutation = useNativeMutation();
  const [chosen, setChosen] = useState('');
  const [reason, setReason] = useState('');
  const items = options.data?.items ?? [];
  const assignmentId = items.length === 1 ? (items[0]?.id ?? '') : chosen;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const sent = await mutation.save(
      `${rosterPath}/shifts/${encodeURIComponent(shift.id)}/assignments`,
      { personId, assignmentId, reason: reason.trim() || undefined },
      anyAnswer,
    );
    if (sent) await onDone(t('assign.done'));
  }

  if (!options.data)
    return <PickerStatus phase={options.phase} empty={false} onReload={options.load} />;
  if (!items.length) return <p role="status">{t('assign.none')}</p>;
  return (
    <form className="cq-block-row" onSubmit={submit}>
      {items.length > 1 ? (
        <FormField label={t('assign.appointment')} required>
          <select required value={chosen} onChange={(event) => setChosen(event.target.value)}>
            <option value="">{t('choose')}</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </FormField>
      ) : null}
      {roster.status === 'PUBLISHED' ? (
        <FormField label={t('form.reason')} hint={t('reasonHint')} required>
          <input
            required
            minLength={10}
            maxLength={1000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
      ) : null}
      <button type="submit" disabled={mutation.loading}>
        {t('assign.submit')}
      </button>
      <StatusBanner error={mutation.error} />
    </form>
  );
}
