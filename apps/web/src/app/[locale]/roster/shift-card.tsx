'use client';

import { useState } from 'react';
import type { RosterAssignmentDetail, RosterDetail, RosterShiftDetail } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { AssignForm } from './assign-form';
import {
  anyAnswer,
  fullName,
  shiftLabel,
  shiftName,
  timeSpan,
  type ShiftProblem,
} from './roster-model';
import { ShiftForm } from './shift-form';

type Removal = { entry: RosterAssignmentDetail | null };

export function ShiftCard({
  roster,
  shift,
  editable,
  problems,
  onDone,
}: {
  roster: RosterDetail;
  shift: RosterShiftDetail;
  editable: boolean;
  problems: ShiftProblem[];
  onDone: (message: string) => unknown;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<Removal | null>(null);
  const published = roster.status === 'PUBLISHED';
  const started = published && Date.parse(shift.startTime) <= Date.now();
  const open = editable && !started;
  const assigned = shift.assignments.length;
  const label = shiftLabel(t, shift, locale);
  const path = `/v1/rosters/${encodeURIComponent(roster.id)}/shifts/${encodeURIComponent(shift.id)}`;

  /** Removes one person, or without one the whole shift. */
  async function remove(entry: RosterAssignmentDetail | null, reason: string) {
    const query = new URLSearchParams(reason ? { reason } : {});
    if (entry) query.set('assignmentId', entry.assignmentId);
    const target = entry ? `${path}/assignments/${encodeURIComponent(entry.id)}` : path;
    const sent = await mutation.send(
      `${target}?${query.toString()}`,
      { method: 'DELETE' },
      anyAnswer,
    );
    if (sent) await onDone(t(entry ? 'shifts.removed' : 'shifts.deleted'));
  }

  return (
    <div>
      <p>
        <strong>{timeSpan(shift, locale)}</strong> {shiftName(t, shift.shiftType)}
        <br />
        {t('shifts.staffing', { assigned, required: shift.minStaffing })}{' '}
        {assigned < shift.minStaffing ? (
          <StatusBadge status="UNDERSTAFFED" state="due" label={t('shifts.understaffed')} />
        ) : null}
      </p>
      {problems.map((problem) => (
        <p key={`${problem.name}-${problem.kind}`} className="cq-form-error">
          {t('shifts.problem', {
            name: problem.name,
            problem: t(`conflict.${t.has(`conflict.${problem.kind}`) ? problem.kind : 'other'}`),
          })}
        </p>
      ))}
      <ul className="cq-finding-list">
        {shift.assignments.map((entry) => (
          <li key={entry.id}>
            <span>{fullName(entry)}</span>
            {entry.absent ? <strong>{t('absent')}</strong> : null}
            {open ? (
              <button
                type="button"
                className="cq-btn-link"
                disabled={mutation.loading}
                aria-label={t('shifts.removeFor', { name: fullName(entry), shift: label })}
                onClick={() => setAsking({ entry })}
              >
                {t('shifts.remove')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {editable && started ? <p>{t('shifts.started')}</p> : null}
      {open ? (
        <>
          <AssignForm roster={roster} shift={shift} onDone={onDone} />
          {editing ? (
            <ShiftForm
              roster={roster}
              shift={shift}
              onClose={() => setEditing(false)}
              onDone={(message) => {
                setEditing(false);
                return onDone(message);
              }}
            />
          ) : (
            <div className="cq-inline-actions">
              <button
                type="button"
                className="cq-btn-secondary cq-btn-sm"
                aria-label={t('shifts.editFor', { shift: label })}
                onClick={() => setEditing(true)}
              >
                {t('shifts.edit')}
              </button>
              <button
                type="button"
                className="cq-btn-secondary cq-btn-sm"
                disabled={mutation.loading}
                aria-label={t('shifts.deleteFor', { shift: label })}
                onClick={() => setAsking({ entry: null })}
              >
                {t('shifts.delete')}
              </button>
            </div>
          )}
        </>
      ) : null}
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          danger
          title={t(asking.entry ? 'shifts.removeTitle' : 'shifts.deleteTitle')}
          confirmLabel={t(asking.entry ? 'shifts.remove' : 'shifts.delete')}
          reason={published ? { label: t('form.reason'), minLength: 10 } : undefined}
          onConfirm={(reason) => remove(asking.entry, reason)}
          onClose={() => setAsking(null)}
        >
          <p>
            {asking.entry
              ? t('shifts.removeText', { name: fullName(asking.entry), shift: label })
              : t('shifts.deleteText', { shift: label })}
          </p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
