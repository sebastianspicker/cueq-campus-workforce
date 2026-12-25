'use client';

import { useState } from 'react';
import { WorkflowInstanceSchema, type WorkflowInboxItem } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { isOutOfDate } from './decision-logic';
import { HandOverDialog } from './hand-over-dialog';
import { requestPerson } from './request-text';

type Action = WorkflowInboxItem['availableActions'][number];

/** The note belongs to this one request: render it with the request's id as its key. */
export function RequestDecision({
  item,
  line,
  selfId,
  onDone,
  onOutOfDate,
}: {
  item: WorkflowInboxItem;
  line: string;
  selfId: string;
  onDone: (action: Action) => Promise<unknown>;
  /** Somebody else was quicker: read the request and the list again. */
  onOutOfDate: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.approvals');
  const mutation = useNativeMutation();
  const [note, setNote] = useState('');
  const [noteMissing, setNoteMissing] = useState(false);
  const [asking, setAsking] = useState<'DELEGATE' | 'CANCEL' | null>(null);
  const can = (action: Action) => item.availableActions.includes(action);
  const decides = can('APPROVE') || can('REJECT');

  function send(action: Action, extra: { reason?: string; delegateToId?: string } = {}) {
    return mutation.save(
      `/v1/workflows/${item.id}/decision`,
      { assignmentId: item.assignmentId ?? undefined, action, ...extra },
      WorkflowInstanceSchema,
      () => onDone(action),
      (cause) => (isOutOfDate(cause) ? onOutOfDate() : undefined),
    );
  }
  function reject() {
    setNoteMissing(!note.trim());
    if (note.trim()) void send('REJECT', { reason: note.trim() });
  }

  // The reason for a refusal stays, although nothing is left to do.
  if (!item.availableActions.length) return <StatusBanner error={mutation.error} />;
  return (
    <section aria-labelledby="decision-title">
      <h3 id="decision-title">{t(decides ? 'decide' : 'yourRequest')}</h3>
      <StatusBanner error={mutation.error} />
      {decides ? (
        <FormField
          label={t('note', { name: requestPerson(item) })}
          hint={t('noteHint')}
          error={noteMissing ? t('noteMissing') : null}
        >
          <textarea
            rows={3}
            maxLength={1000}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              setNoteMissing(false);
            }}
          />
        </FormField>
      ) : null}
      <div className="cq-inline-actions">
        {can('APPROVE') ? (
          <button
            type="button"
            disabled={mutation.loading}
            onClick={() => void send('APPROVE', { reason: note.trim() || undefined })}
          >
            {t('action.APPROVE')}
          </button>
        ) : null}
        {can('REJECT') ? (
          <button
            type="button"
            className="cq-btn-secondary"
            disabled={mutation.loading}
            onClick={reject}
          >
            {t('action.REJECT')}
          </button>
        ) : null}
        {(['DELEGATE', 'CANCEL'] as const).filter(can).map((action) => (
          <button
            key={action}
            type="button"
            className="cq-btn-link"
            disabled={mutation.loading}
            onClick={() => setAsking(action)}
          >
            {t(`action.${action}`)}
          </button>
        ))}
      </div>
      {asking === 'DELEGATE' ? (
        <HandOverDialog
          item={item}
          selfId={selfId}
          onClose={() => setAsking(null)}
          onConfirm={(delegateToId) => send('DELEGATE', { delegateToId })}
        />
      ) : null}
      {asking === 'CANCEL' ? (
        <ConfirmDialog
          title={t('cancelTitle')}
          confirmLabel={t('action.CANCEL')}
          danger
          onClose={() => setAsking(null)}
          onConfirm={() => send('CANCEL')}
        >
          <p>{line}</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
