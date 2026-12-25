'use client';

import { useState } from 'react';
import { ShiftSwapConsentListSchema } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { StatusBanner } from '../../../components/StatusBanner';
import {
  useNativeMutation,
  useNativeResource,
} from '../../../shared/native-hr/use-native-resource';
import { anyAnswer, shiftLabel } from './roster-model';

/** Swaps that wait for the signed-in person's answer; nothing is shown while there are none. */
export function SwapConsents({ onDone }: { onDone: (message: string) => unknown }) {
  const t = useTranslations('pages.roster');
  const locale = useLocale();
  const waiting = useNativeResource(
    '/v1/workflows/shift-swaps/consents',
    ShiftSwapConsentListSchema,
  );
  const mutation = useNativeMutation();
  const [asking, setAsking] = useState<{ id: string; accept: boolean; text: string } | null>(null);
  const items = waiting.data?.items ?? [];

  async function answer(id: string, accept: boolean) {
    const sent = await mutation.save(
      `/v1/workflows/shift-swaps/${encodeURIComponent(id)}/consent`,
      { accept },
      anyAnswer,
      waiting.load,
    );
    if (sent) await onDone(t(accept ? 'consent.accepted' : 'consent.declined'));
  }

  return (
    <>
      <StatusBanner error={mutation.error ?? waiting.error} />
      {items.length ? (
        <section className="cq-notice" aria-labelledby="swap-consents">
          <h2 id="swap-consents">{t('consent.title')}</h2>
          <ul className="cq-checks">
            {items.map((item) => {
              const shift = shiftLabel(t, item, locale);
              const text = t('consent.text', { name: item.fromPersonName, shift });
              return (
                <li key={item.workflowId}>
                  <p>{text}</p>
                  <p>{item.organizationUnitName}</p>
                  <p>{t('consent.reason', { reason: item.reason })}</p>
                  <div className="cq-inline-actions">
                    {[true, false].map((accept) => (
                      <button
                        key={String(accept)}
                        type="button"
                        className={accept ? undefined : 'cq-btn-secondary'}
                        disabled={mutation.loading}
                        aria-label={t(accept ? 'consent.acceptFor' : 'consent.declineFor', {
                          shift,
                        })}
                        onClick={() => setAsking({ id: item.workflowId, accept, text })}
                      >
                        {t(accept ? 'consent.accept' : 'consent.decline')}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={t(asking.accept ? 'consent.acceptTitle' : 'consent.declineTitle')}
          confirmLabel={t(asking.accept ? 'consent.accept' : 'consent.decline')}
          onConfirm={() => answer(asking.id, asking.accept)}
          onClose={() => setAsking(null)}
        >
          <p>{asking.text}</p>
          <p>{t(asking.accept ? 'consent.acceptEffect' : 'consent.declineEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}
