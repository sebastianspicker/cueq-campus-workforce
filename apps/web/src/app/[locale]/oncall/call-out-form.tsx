'use client';

import { useState, type FormEvent } from 'react';
import type { OnCallRotation } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { CallOutFields, EMPTY_CALL_OUT, type CallOutProblem } from './call-out-fields';
import { anyAnswer, callOutTimes, insideRotation, rotationDays } from './oncall-model';

export function CallOutForm({
  rotation,
  onDone,
  onClose,
}: {
  rotation: OnCallRotation;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('pages.oncall');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY_CALL_OUT);
  const [problem, setProblem] = useState<CallOutProblem>(null);
  const times = callOutTimes(draft.day, draft.start, draft.end);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!times) return setProblem('invalidTime');
    if (!insideRotation(rotation, times)) return setProblem('outside');
    setProblem(null);
    const sent = await mutation.save(
      '/v1/oncall/deployments',
      {
        rotationId: rotation.id,
        personId: rotation.personId,
        assignmentId: rotation.assignmentId,
        startTime: times.startTime,
        endTime: times.endTime,
        remote: draft.place === 'remote',
        ticketReference: draft.reference.trim() || undefined,
        description: draft.description.trim() || undefined,
      },
      anyAnswer,
    );
    if (sent) onDone(t('callOut.done'));
  }

  return (
    <form className="cq-form-stack" aria-label={t('callOut.record')} onSubmit={submit}>
      <h4>{t('callOut.record')}</h4>
      <CallOutFields
        draft={draft}
        setDraft={setDraft}
        problem={problem}
        days={rotationDays(rotation)}
        group={rotation.id}
      />
      <StatusBanner error={mutation.error} />
      <div className="cq-inline-actions">
        <button type="submit" disabled={mutation.loading}>
          {t('callOut.record')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
