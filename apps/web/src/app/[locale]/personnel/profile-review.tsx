'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { PersonnelProfileSchema, ProfileChangeSchema } from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { DetailHeading } from '../../../shared/native-hr/detail-heading';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import type { NamedChange } from './profile-changes';

/** Old and new value side by side, then the decision with its reason. */
export function ProfileReview({
  change,
  after,
  onDone,
}: {
  change: NamedChange;
  after: () => Promise<unknown>;
  onDone: () => void;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const profile = useNativeResource(`/v1/personnel/${change.personId}`, PersonnelProfileSchema);
  const mutation = useNativeMutation();
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [decided, setDecided] = useState(false);
  const current = profile.data?.fields.find((field) => field.key === change.fieldKey)?.value;
  const field = common(`fields.${change.fieldKey}`);
  const oldValue =
    profile.phase === 'ready'
      ? (current ?? t('notRecorded'))
      : profile.phase === 'loading'
        ? common('loading')
        : t('oldValueHidden');
  const values = (
    <dl className="cq-kv-grid">
      <div>
        <dt>{t(decided ? 'currentValue' : 'oldValue')}</dt>
        <dd>{oldValue}</dd>
      </div>
      <div>
        <dt>{t('newValue')}</dt>
        <dd>{change.requestedValue ?? t('valueRemoved')}</dd>
      </div>
    </dl>
  );
  return (
    <div className="cq-list-item">
      <DetailHeading>{t('reviewOf', { field, name: change.personName })}</DetailHeading>
      {values}
      <div className="cq-inline-actions">
        {decided ? null : <DecisionButtons disabled={mutation.loading} onDecide={setDecision} />}
        <button type="button" className="cq-btn-link" onClick={onDone}>
          {t('closeReview')}
        </button>
      </div>
      <StatusBanner error={mutation.error} message={mutation.message} />
      {decision ? (
        <ConfirmDialog
          title={t(decision === 'APPROVE' ? 'approveTitle' : 'rejectTitle', {
            field,
            name: change.personName,
          })}
          confirmLabel={t(decision === 'APPROVE' ? 'approve' : 'reject')}
          danger={decision === 'REJECT'}
          reason={{ label: common('fields.reason'), minLength: 1, hint: t('reasonVisible') }}
          onClose={() => setDecision(null)}
          onConfirm={async (reason) => {
            const result = await mutation.save(
              `/v1/personnel/changes/${change.id}/review`,
              { decision, reason },
              ProfileChangeSchema,
              () => Promise.all([after(), profile.load()]),
            );
            if (result) setDecided(true);
          }}
        >
          {values}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function DecisionButtons({
  disabled,
  onDecide,
}: {
  disabled: boolean;
  onDecide: (decision: 'APPROVE' | 'REJECT') => void;
}) {
  const t = useTranslations('pages.personnel');
  return (
    <>
      <button type="button" disabled={disabled} onClick={() => onDecide('APPROVE')}>
        {t('approve')}
      </button>
      <button
        type="button"
        className="cq-btn-secondary"
        disabled={disabled}
        onClick={() => onDecide('REJECT')}
      >
        {t('reject')}
      </button>
    </>
  );
}
