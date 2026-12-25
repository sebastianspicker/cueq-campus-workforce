'use client';

import { useState, type FormEvent } from 'react';
import { RosterDetailSchema, WorkflowInstanceSchema, type OwnShift } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { PickerStatus } from '../../../shared/native-hr/picker-status';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { fullName, shiftLabel } from './roster-model';

/**
 * The colleagues come from the current roster of the same unit, which everybody there may read; the
 * API checks again whether the chosen one may take the shift.
 */
export function SwapRequest({
  shift,
  personId,
  onClose,
  onDone,
}: {
  shift: OwnShift;
  personId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const current = useNativeResource(
    `/v1/rosters/current?assignmentId=${encodeURIComponent(shift.assignmentId)}`,
    RosterDetailSchema,
  );
  const mutation = useNativeMutation();
  const [toPersonId, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const colleagues =
    current.data?.organizationUnitId === shift.organizationUnitId
      ? current.data.members.filter((member) => member.id !== personId)
      : [];
  const chosen = colleagues.find((member) => member.id === toPersonId);
  const name = chosen ? `${chosen.firstName} ${chosen.lastName}` : '';

  async function send() {
    const sent = await mutation.save(
      '/v1/workflows/shift-swaps',
      {
        shiftId: shift.shiftId,
        assignmentId: shift.assignmentId,
        fromPersonId: personId,
        toPersonId,
        reason: reason.trim(),
      },
      WorkflowInstanceSchema,
    );
    if (sent) onDone(t('swap.done', { name }));
  }

  const cancel = (
    <button type="button" className="cq-btn-secondary cq-btn-sm" onClick={onClose}>
      {t('cancel')}
    </button>
  );
  // A list that could not be loaded says nothing about who is there.
  if (current.phase !== 'ready')
    return (
      <div className="cq-notice">
        <PickerStatus phase={current.phase} empty={false} onReload={current.load} />
        {cancel}
      </div>
    );
  if (!colleagues.length)
    return (
      <div className="cq-notice">
        <p>{t('swap.noColleagues')}</p>
        {cancel}
      </div>
    );
  return (
    <form
      className="cq-form-stack"
      aria-label={t('mine.swapFor', { shift: shiftLabel(t, shift, locale) })}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        setAsking(true);
      }}
    >
      <p>{t('swap.explain')}</p>
      <FormField label={t('swap.colleague')} required>
        <select required value={toPersonId} onChange={(event) => setTo(event.target.value)}>
          <option value="">{t('choose')}</option>
          {colleagues.map((member) => (
            <option key={member.id} value={member.id}>
              {fullName(member)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField
        label={t('swap.reason')}
        hint={t('reasonHint')}
        error={mutation.refused.has('reason') ? t('invalidField') : null}
        required
      >
        <textarea
          required
          minLength={10}
          maxLength={1000}
          rows={2}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </FormField>
      <StatusBanner error={mutation.error} />
      <div className="cq-inline-actions">
        <button type="submit" disabled={mutation.loading}>
          {t('swap.submit')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
      {asking ? (
        <ConfirmDialog
          title={t('swap.confirmTitle')}
          confirmLabel={t('swap.submit')}
          onConfirm={send}
          onClose={() => setAsking(false)}
        >
          <p>{t('swap.confirmText', { name, shift: shiftLabel(t, shift, locale) })}</p>
        </ConfirmDialog>
      ) : null}
    </form>
  );
}
