'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { SectionCard } from '../../components/SectionCard';
import { StatusBanner } from '../../components/StatusBanner';
import type { NativePhase } from './use-native-resource';

/** Missing rights and a missing service get their own explanation; the rest says what happened. */
function failureText(
  t: ReturnType<typeof useTranslations>,
  phase: NativePhase,
  error: string | null,
): string | null {
  if (phase === 'restricted' || phase === 'unavailable') return t(phase);
  return error ?? (phase === 'error' ? t('error') : null);
}

export function NativePanel({
  title,
  phase,
  refreshing = false,
  error = null,
  empty,
  reload,
  more,
  children,
}: {
  title: string;
  phase: NativePhase;
  refreshing?: boolean;
  error?: string | null;
  empty?: boolean;
  reload: () => Promise<unknown>;
  more?: () => Promise<unknown>;
  children?: ReactNode;
}) {
  const t = useTranslations('pages.nativeHr');
  return (
    <SectionCard className="cq-native-panel">
      <div className="cq-ledger-section-head">
        <h2>{t(title)}</h2>
        <button
          type="button"
          className="cq-btn-link"
          disabled={phase === 'loading' || refreshing}
          aria-label={`${t(refreshing ? 'loading' : 'reload')}: ${t(title)}`}
          onClick={() => void reload()}
        >
          {t(refreshing ? 'loading' : 'reload')}
        </button>
      </div>
      {phase === 'loading' ? <p role="status">{t('loading')}</p> : null}
      <StatusBanner error={failureText(t, phase, error)} />
      {phase === 'ready' && empty ? <p>{t('empty')}</p> : null}
      {phase === 'ready' ? children : null}
      {phase === 'ready' && more ? (
        <button
          type="button"
          disabled={refreshing}
          aria-label={`${t('more')}: ${t(title)}`}
          onClick={() => void more()}
        >
          {t('more')}
        </button>
      ) : null}
    </SectionCard>
  );
}
