'use client';

import { OutboxEventSchema, RequeueOutboxEventsResultSchema } from '@cueq/contracts';
import { useLocale, type useTranslations } from 'next-intl';
import { useState } from 'react';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { formatDateTime } from '../../../shared/time/format';
import { eventKey } from './logic';
import { SendNow } from './send-now';

type TranslationFn = ReturnType<typeof useTranslations>;
const EventListSchema = OutboxEventSchema.array();

export function UndeliveredEvents({ t, admin }: { t: TranslationFn; admin: boolean }) {
  const locale = useLocale();
  const events = useNativeResource('/v1/integrations/events/outbox?status=FAILED', EventListSchema);
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  const [requeued, setRequeued] = useState<number | null>(null);
  return (
    <ResourceSection
      title={t('undelivered')}
      resource={events}
      empty={!events.data?.length && t('nothingUndelivered')}
      toolbar={
        <>
          <p>{t('undeliveredIntro')}</p>
          {admin ? <SendNow t={t} after={events.load} /> : null}
        </>
      }
    >
      <StatusBanner
        error={mutation.error}
        message={requeued === null ? null : t('requeued', { count: requeued })}
      />
      {events.data?.length ? (
        <div className="cq-table-scroll">
          <table className="cq-data-table">
            <thead>
              <tr>
                <th scope="col">{t('happened')}</th>
                <th scope="col">{t('event')}</th>
                <th scope="col">{t('webhook')}</th>
                <th scope="col">{t('attempts')}</th>
                <th scope="col">{t('lastError')}</th>
              </tr>
            </thead>
            <tbody>
              {events.data.map((event) => (
                <tr key={event.id}>
                  <th scope="row">{formatDateTime(event.createdAt, locale)}</th>
                  <td>{t(eventKey(event.eventType))}</td>
                  <td>{event.lastFailure?.endpointName}</td>
                  <td>{event.attempts}</td>
                  <td>{event.lastFailure?.error ?? event.lastError}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {admin && events.data?.length ? (
        <button type="button" disabled={mutation.loading} onClick={() => setAsking(true)}>
          {t('requeue')}
        </button>
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={t('requeueTitle')}
          confirmLabel={t('requeue')}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            setRequeued(null);
            const result = await mutation.save(
              '/v1/integrations/events/outbox/requeue',
              {},
              RequeueOutboxEventsResultSchema,
              events.load,
            );
            if (result) setRequeued(result.requeued);
          }}
        >
          <p>{t('requeueEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </ResourceSection>
  );
}
