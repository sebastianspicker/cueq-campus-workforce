'use client';

import { useState } from 'react';
import type { OnCallDeployment } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { formatDateTime } from '../../../shared/time/format';
import { CallOutChange } from './call-out-change';
import { anyAnswer, personName } from './oncall-model';

/** Everybody who finds a call-out in their list may change it: the list holds nothing else. */
export function CallOutItem({
  call,
  onChanged,
}: {
  call: OnCallDeployment;
  onChanged: (message: string) => void;
}) {
  const t = useTranslations('pages.oncall');
  const locale = useLocale();
  const mutation = useNativeMutation();
  const [changing, setChanging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const name = personName(call);
  const span = t('span', {
    from: formatDateTime(call.startTime, locale),
    to: call.endTime ? formatDateTime(call.endTime, locale) : '–',
  });
  const of = { name, span };

  async function remove(reason: string) {
    const sent = await mutation.save(
      `/v1/oncall/deployments/${encodeURIComponent(call.id)}/remove`,
      { reason },
      anyAnswer,
    );
    if (sent) onChanged(t('callOuts.removed'));
  }

  return (
    <li>
      <h3>{name}</h3>
      <p>{span}</p>
      <p>
        {call.organizationUnitName}
        <br />
        {t(call.remote ? 'callOut.remote' : 'callOut.onSite')}
      </p>
      {call.ticketReference ? (
        <p>{t('callOuts.reference', { reference: call.ticketReference })}</p>
      ) : null}
      {call.description ? <p>{call.description}</p> : null}
      <div className="cq-inline-actions">
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          aria-label={t('callOuts.changeFor', of)}
          onClick={() => setChanging(true)}
        >
          {t('callOuts.change')}
        </button>
        <button
          type="button"
          className="cq-btn-secondary cq-btn-sm"
          aria-label={t('callOuts.removeFor', of)}
          disabled={mutation.loading}
          onClick={() => setRemoving(true)}
        >
          {t('callOuts.remove')}
        </button>
      </div>
      {changing ? (
        <CallOutChange
          call={call}
          onDone={(message) => {
            setChanging(false);
            onChanged(message);
          }}
          onClose={() => setChanging(false)}
        />
      ) : null}
      <StatusBanner error={mutation.error} />
      {removing ? (
        <ConfirmDialog
          danger
          title={t('callOuts.removeTitle')}
          confirmLabel={t('callOuts.remove')}
          reason={{ label: t('callOuts.reason'), hint: t('callOuts.reasonHint'), minLength: 10 }}
          onConfirm={remove}
          onClose={() => setRemoving(false)}
        >
          <p>{t('callOuts.removeText', of)}</p>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
