'use client';

import { useState, type FormEvent } from 'react';
import type { OnCallDeployment } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { CallOutFields, type CallOutProblem } from './call-out-fields';
import { anyAnswer, callOutChanges, callOutDraft } from './oncall-model';

export function CallOutChange({
  call,
  onDone,
  onClose,
}: {
  call: OnCallDeployment;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('pages.oncall');
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(() => callOutDraft(call));
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<CallOutProblem>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const changes = callOutChanges(call, draft, reason);
    if (!changes) return setProblem('invalidTime');
    setProblem(null);
    const sent = await mutation.send(
      `/v1/oncall/deployments/${encodeURIComponent(call.id)}`,
      { method: 'PATCH', body: JSON.stringify(changes) },
      anyAnswer,
    );
    if (sent) onDone(t('callOuts.changed'));
  }

  return (
    <form className="cq-form-stack" aria-label={t('callOuts.changeTitle')} onSubmit={submit}>
      <h4>{t('callOuts.changeTitle')}</h4>
      <CallOutFields
        draft={draft}
        setDraft={setDraft}
        problem={problem}
        group={`change-${call.id}`}
      />
      <FormField label={t('callOuts.reason')} hint={t('callOuts.reasonHint')} required>
        <textarea
          required
          rows={2}
          minLength={10}
          maxLength={1000}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </FormField>
      <StatusBanner error={mutation.error} />
      <div className="cq-inline-actions">
        <button type="submit" disabled={mutation.loading}>
          {t('callOuts.save')}
        </button>
        <button type="button" className="cq-btn-secondary" onClick={onClose}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
