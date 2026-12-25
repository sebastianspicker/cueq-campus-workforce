'use client';

import { useState } from 'react';
import {
  WebhookEndpointSchema,
  WebhookEndpointWithSecretSchema,
  type WebhookEndpoint,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBadge } from '../../../components/StatusBadge';
import { StatusBanner } from '../../../components/StatusBanner';
import { ResourceSection } from '../../../shared/native-hr/resource-section';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { eventKey } from './logic';
import { NewSecret, type Secret } from './new-secret';
import { NewWebhook } from './new-webhook';

type TranslationFn = ReturnType<typeof useTranslations>;
const EndpointListSchema = WebhookEndpointSchema.array();

export function Webhooks({ t, admin }: { t: TranslationFn; admin: boolean }) {
  const endpoints = useNativeResource('/v1/integrations/webhooks/endpoints', EndpointListSchema);
  const [secret, setSecret] = useState<Secret | null>(null);
  return (
    <ResourceSection
      title={t('webhooks')}
      resource={endpoints}
      empty={!endpoints.data?.length && t('noWebhooks')}
      toolbar={<p>{t('webhooksIntro')}</p>}
    >
      {secret ? <NewSecret t={t} secret={secret} onClose={() => setSecret(null)} /> : null}
      <ul className="cq-list-stack">
        {endpoints.data?.map((endpoint) => (
          <Endpoint
            key={endpoint.id}
            t={t}
            endpoint={endpoint}
            admin={admin}
            onSecret={setSecret}
            after={endpoints.load}
          />
        ))}
      </ul>
      <NewWebhook t={t} onSecret={setSecret} after={endpoints.load} />
    </ResourceSection>
  );
}

function Endpoint({
  t,
  endpoint,
  admin,
  onSecret,
  after,
}: {
  t: TranslationFn;
  endpoint: WebhookEndpoint;
  admin: boolean;
  onSecret: (secret: Secret) => void;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState<'switch' | 'rotate' | null>(null);
  const toggle = endpoint.isActive ? 'deactivate' : 'activate';
  const named = { name: endpoint.name };
  return (
    <li className="cq-list-item">
      <h3>{endpoint.name}</h3>
      <p className="cq-mono">{endpoint.url}</p>
      <p>
        {t('sends', {
          events: endpoint.subscribedEvents.map((type) => t(eventKey(type))).join(', '),
        })}
      </p>
      <StatusBadge
        status={endpoint.isActive ? 'ACTIVE' : 'INACTIVE'}
        label={t(endpoint.isActive ? 'active' : 'inactive')}
      />
      {admin ? (
        <div className="cq-inline-actions">
          <button
            type="button"
            className="cq-btn-secondary cq-btn-sm"
            aria-label={t(`${toggle}Named`, named)}
            onClick={() => setAsking('switch')}
          >
            {t(toggle)}
          </button>
          <button
            type="button"
            className="cq-btn-secondary cq-btn-sm"
            aria-label={t('rotateNamed', named)}
            onClick={() => setAsking('rotate')}
          >
            {t('rotate')}
          </button>
        </div>
      ) : null}
      <StatusBanner error={mutation.error} message={mutation.message ? t('webhookSaved') : null} />
      {asking === 'switch' ? (
        <ConfirmDialog
          title={t(`${toggle}Title`, named)}
          confirmLabel={t(toggle)}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            mutation.send(
              `/v1/integrations/webhooks/endpoints/${endpoint.id}`,
              { method: 'PATCH', body: JSON.stringify({ isActive: !endpoint.isActive }) },
              WebhookEndpointSchema,
              () => after(),
            )
          }
        >
          <p>{t(`${toggle}WebhookEffect`)}</p>
        </ConfirmDialog>
      ) : null}
      {asking === 'rotate' ? (
        <ConfirmDialog
          title={t('rotateTitle', named)}
          confirmLabel={t('rotate')}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            const result = await mutation.save(
              `/v1/integrations/webhooks/endpoints/${endpoint.id}/rotate-secret`,
              {},
              WebhookEndpointWithSecretSchema,
              () => after(),
            );
            if (result) onSecret({ name: result.name, value: result.signingSecret });
          }}
        >
          <p>{t('rotateEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </li>
  );
}
