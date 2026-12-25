'use client';

import { useState } from 'react';
import {
  WorkflowDelegationCandidateListSchema,
  type WorkflowDelegationCandidate,
  type WorkflowInboxItem,
} from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { handOverChoices, handOverPath } from './decision-logic';

/** Passes a request on; only people who may decide it are offered. */
export function HandOverDialog({
  item,
  selfId,
  onConfirm,
  onClose,
}: {
  item: WorkflowInboxItem;
  selfId: string;
  onConfirm: (delegateToId: string) => unknown;
  onClose: () => void;
}) {
  const t = useTranslations('pages.approvals');
  const [chosen, setChosen] = useState('');
  return (
    <ConfirmDialog
      title={t('delegateTitle')}
      confirmLabel={t('action.DELEGATE')}
      confirmDisabled={!chosen}
      onClose={onClose}
      onConfirm={() => onConfirm(chosen)}
    >
      <p>{t('delegateText')}</p>
      <Choice item={item} selfId={selfId} value={chosen} onChange={setChosen} />
    </ConfirmDialog>
  );
}

function Choice({
  item,
  selfId,
  value,
  onChange,
}: {
  item: WorkflowInboxItem;
  selfId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('pages.approvals');
  const { data, error } = useNativeResource(
    handOverPath(item, selfId),
    WorkflowDelegationCandidateListSchema,
  );
  if (!data)
    return error ? (
      <StatusBanner error={t('delegateFailed')} />
    ) : (
      <p role="status">{t('delegateLoading')}</p>
    );
  const people: WorkflowDelegationCandidate[] = handOverChoices(data, item, selfId);
  if (!people.length) return <p>{t('delegateNobody')}</p>;
  return (
    <FormField label={t('delegateTo')} required>
      <select required value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('delegateChoose')}</option>
        {people.map((person) => (
          <option key={person.id} value={person.id}>
            {person.name}
          </option>
        ))}
      </select>
    </FormField>
  );
}
