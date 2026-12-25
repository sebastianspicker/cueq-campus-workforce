'use client';

import { useState } from 'react';
import type { OnCallRotation } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDateTime } from '../../../shared/time/format';
import { CallOutForm } from './call-out-form';
import { anyAnswer, personName, type RotationState } from './oncall-model';
import { RotationForm } from './rotation-form';

export function RotationItem({
  rotation,
  manages,
  state,
  onChanged,
}: {
  rotation: OnCallRotation;
  manages: boolean;
  state: RotationState;
  onChanged: (message: string) => void;
}) {
  const t = useTranslations('pages.oncall');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [open, setOpen] = useState<'change' | 'callOut' | null>(null);
  const [asking, setAsking] = useState(false);
  const name = personName(rotation);
  const span = t('span', {
    from: formatDateTime(rotation.startTime, locale),
    to: formatDateTime(rotation.endTime, locale),
  });
  const of = { name, span };

  async function withdraw() {
    const query = new URLSearchParams({ assignmentId: rotation.assignmentId });
    const sent = await mutation.send(
      `/v1/oncall/rotations/${encodeURIComponent(rotation.id)}?${query.toString()}`,
      { method: 'DELETE' },
      anyAnswer,
    );
    if (sent) onChanged(t('rotations.withdrawn'));
  }
  function done(message: string) {
    setOpen(null);
    onChanged(message);
  }
  const action = (label: string, name: string, onClick: () => void) => (
    <button
      type="button"
      className="cq-btn-secondary cq-btn-sm"
      aria-label={name}
      onClick={onClick}
    >
      {label}
    </button>
  );

  return (
    <li>
      <h3>{name}</h3>
      {state === 'running' ? (
        <StatusBadge status="RUNNING" state="due" label={t('rotations.now')} />
      ) : null}
      <p>{span}</p>
      <p>
        {rotation.organizationUnitName}
        <br />
        {t(`type.${rotation.rotationType}`)}
      </p>
      {rotation.note ? <p>{rotation.note}</p> : null}
      {manages || state !== 'upcoming' ? (
        <div className="cq-inline-actions">
          {state !== 'upcoming'
            ? action(t('callOut.record'), t('callOut.recordFor', of), () => setOpen('callOut'))
            : null}
          {manages && state !== 'over'
            ? action(t('rotations.change'), t('rotations.changeFor', of), () => setOpen('change'))
            : null}
          {manages && state === 'upcoming'
            ? action(t('rotations.withdraw'), t('rotations.withdrawFor', of), () => setAsking(true))
            : null}
        </div>
      ) : null}
      {open === 'change' ? (
        <RotationForm
          unitId={rotation.organizationUnitId}
          rotation={rotation}
          onDone={done}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open === 'callOut' ? (
        <CallOutForm rotation={rotation} onDone={done} onClose={() => setOpen(null)} />
      ) : null}
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          danger
          title={t('rotations.withdrawTitle')}
          confirmLabel={t('rotations.withdraw')}
          onConfirm={withdraw}
          onClose={() => setAsking(false)}
        >
          <p>{t('rotations.withdrawText', of)}</p>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
