'use client';

import {
  WebhookDispatchAcceptedSchema,
  WebhookDispatchJobSchema,
  type WebhookDispatchJob,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';

type TranslationFn = ReturnType<typeof useTranslations>;
/** The API looks for new jobs every 30 seconds. */
const POLL_MS = 5_000;

/** Starts a dispatch by hand, for administrators, and follows it until it is done. */
export function SendNow({ t, after }: { t: TranslationFn; after: () => Promise<unknown> }) {
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  return (
    <>
      <button type="button" disabled={mutation.loading} onClick={() => setAsking(true)}>
        {t('sendNow')}
      </button>
      <StatusBanner error={mutation.error} />
      {jobId ? <DispatchProgress key={jobId} t={t} jobId={jobId} after={after} /> : null}
      {asking ? (
        <ConfirmDialog
          title={t('sendTitle')}
          confirmLabel={t('sendNow')}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            setJobId(null);
            const accepted = await mutation.save(
              '/v1/integrations/webhooks/dispatch',
              {},
              WebhookDispatchAcceptedSchema,
            );
            if (accepted) setJobId(accepted.jobId);
          }}
        >
          <p>{t('sendEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function DispatchProgress({
  t,
  jobId,
  after,
}: {
  t: TranslationFn;
  jobId: string;
  after: () => Promise<unknown>;
}) {
  const { data, error, load } = useNativeResource(
    `/v1/integrations/webhooks/dispatch-jobs/${jobId}`,
    WebhookDispatchJobSchema,
  );
  const done = data?.status === 'SUCCEEDED';
  useEffect(() => {
    if (done) {
      void after();
      return;
    }
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [done, load, after]);
  return <StatusBanner message={data ? jobText(t, data) : null} error={error} />;
}

export function jobText(t: TranslationFn, job: WebhookDispatchJob): string {
  if (job.status === 'PENDING') return t('jobPending');
  const { processed, total, delivered, failed, skipped, configurationFaults } = job;
  if (job.status === 'RUNNING') return t('jobRunning', { processed, total });
  if (!total) return t('jobNothing');
  return t('jobDone', { delivered, failed, skipped, configurationFaults });
}
