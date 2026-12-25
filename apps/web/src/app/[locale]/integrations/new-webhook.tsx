'use client';

import { useState } from 'react';
import {
  CreateWebhookEndpointSchema,
  DomainEventTypeSchema,
  WebhookEndpointWithSecretSchema,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { eventKey } from './logic';
import type { Secret } from './new-secret';

type TranslationFn = ReturnType<typeof useTranslations>;
const EMPTY = { name: '', url: '', subscribedEvents: [] as string[] };

export function NewWebhook({
  t,
  onSecret,
  after,
}: {
  t: TranslationFn;
  onSecret: (secret: Secret) => void;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [draft, setDraft] = useState(EMPTY);
  const body = CreateWebhookEndpointSchema.safeParse(draft);
  return (
    <details>
      <summary>{t('newWebhook')}</summary>
      <form
        className="cq-form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (body.success)
            void mutation
              .save(
                '/v1/integrations/webhooks/endpoints',
                body.data,
                WebhookEndpointWithSecretSchema,
                () => after(),
              )
              .then((result) => {
                if (!result) return;
                onSecret({ name: result.name, value: result.signingSecret });
                setDraft(EMPTY);
              });
        }}
      >
        <div className="cq-grid-2">
          <FormField label={t('webhookName')} required>
            <input
              required
              maxLength={200}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </FormField>
          <FormField label={t('url')} hint={t('urlHint')} required>
            <input
              type="url"
              required
              value={draft.url}
              onChange={(event) => setDraft({ ...draft, url: event.target.value })}
            />
          </FormField>
        </div>
        <fieldset className="cq-choices">
          <legend className="cq-form-label">{t('whichEvents')}</legend>
          {DomainEventTypeSchema.options.map((type) => (
            <label key={type} className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={draft.subscribedEvents.includes(type)}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    subscribedEvents: event.target.checked
                      ? [...draft.subscribedEvents, type]
                      : draft.subscribedEvents.filter((entry) => entry !== type),
                  })
                }
              />
              {t(eventKey(type))}
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={mutation.loading || !body.success}>
          {t('createWebhook')}
        </button>
      </form>
      <StatusBanner error={mutation.error} />
    </details>
  );
}
