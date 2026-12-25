'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { LoadingSpinner } from '../../components/LoadingSpinner';
import { SectionCard } from '../../components/SectionCard';
import { StatusBanner } from '../../components/StatusBanner';
import type { NativePhase } from './use-native-resource';

interface SectionResource {
  phase: NativePhase;
  refreshing: boolean;
  error: string | null;
  load: () => unknown;
  data: object | null;
  more?: () => unknown;
}

/** A section fed by one request: loading, failed, empty and content look different. */
export function ResourceSection({
  title,
  resource,
  empty,
  toolbar,
  children,
}: {
  title: string;
  resource: SectionResource;
  /** What the section is for and what to do first; set it when there is nothing to show. */
  empty?: string | false;
  /** What the section is for, filters and choices; they stay while another list loads, so the focus is not lost. */
  toolbar?: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('pages.nativeHr');
  const { phase, data, error } = resource;
  const closed = phase === 'restricted' || phase === 'unavailable';
  const hasMore = Boolean((data as { nextCursor?: string | null } | null)?.nextCursor);
  return (
    <SectionCard>
      <h2>{title}</h2>
      {toolbar}
      {phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
      <StatusBanner
        error={closed ? t(phase) : (error ?? (phase === 'error' ? t('error') : null))}
      />
      {phase === 'error' || (data && error) ? (
        <button type="button" className="cq-btn-secondary" onClick={() => void resource.load()}>
          {t('reload')}
        </button>
      ) : null}
      {data && empty ? <p>{empty}</p> : null}
      {data ? children : null}
      {hasMore && resource.more ? (
        <button
          type="button"
          className="cq-btn-secondary"
          disabled={resource.refreshing}
          onClick={() => void resource.more?.()}
        >
          {t('more')}
        </button>
      ) : null}
    </SectionCard>
  );
}
