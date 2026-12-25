'use client';

import { useState } from 'react';
import { LifecycleTemplateSchema, type LifecycleTemplate } from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';

type TranslationFn = ReturnType<typeof useTranslations>;

export function ActivateTemplate({
  t,
  template,
  saved,
  after,
}: {
  t: TranslationFn;
  template: LifecycleTemplate;
  saved: boolean;
  after: () => Promise<unknown>;
}) {
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState(false);
  const [retireOlderVersions, setRetire] = useState(false);
  return (
    <>
      {saved ? null : <p>{t('saveFirst')}</p>}
      <div>
        <button type="button" disabled={!saved || mutation.loading} onClick={() => setAsking(true)}>
          {t('activate')}
        </button>
      </div>
      <StatusBanner error={mutation.error} />
      {asking ? (
        <ConfirmDialog
          title={t('activateTitle', { title: template.title, version: template.version })}
          confirmLabel={t('activate')}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            mutation.save(
              `/v1/lifecycle/templates/${template.id}/activate`,
              { retireOlderVersions },
              LifecycleTemplateSchema,
              after,
            )
          }
        >
          <p>{t('activateEffect')}</p>
          {template.version > 1 ? (
            <label className="cq-checkbox-field">
              <input
                type="checkbox"
                checked={retireOlderVersions}
                onChange={(event) => setRetire(event.target.checked)}
              />
              {t('retireOlder')}
            </label>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
