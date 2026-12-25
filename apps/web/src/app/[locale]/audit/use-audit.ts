'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AuditEntriesResultSchema,
  AuditSummaryReportSchema,
  type AuditEntryItem,
  type AuditSummaryReport,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useApiContext } from '../../../platform/http/api-context';
import {
  addCalendarDays,
  berlinInstant,
  berlinMonth,
  monthBounds,
} from '../../../shared/time/calendar-defaults';
import { mergePage, pagePath } from '../../../shared/workspace/cursor-pages';
import { useReadRequests } from '../../../shared/workspace/use-read-requests';

export interface AuditFilter {
  from: string;
  to: string;
  action: string;
  entityType: string;
  actorId: string;
  entityId: string;
  /** Shown instead of the id; not sent. */
  actorName?: string;
}

/** Whole Berlin days: the end is the last millisecond of `to`. */
export function auditEntriesPath(filter: AuditFilter): string {
  const end = Date.parse(berlinInstant(addCalendarDays(filter.to, 1), '00:00')) - 1;
  const params = new URLSearchParams({
    from: berlinInstant(filter.from, '00:00'),
    to: new Date(end).toISOString(),
  });
  for (const key of ['action', 'entityType', 'actorId', 'entityId'] as const) {
    if (filter[key]) params.set(key, filter[key]);
  }
  return `/v1/audit-entries?${params.toString()}`;
}

export function useAudit(t: ReturnType<typeof useTranslations>) {
  const { apiRequest } = useApiContext();
  const reads = useReadRequests(apiRequest);
  const [filter, setFilter] = useState<AuditFilter>(() => {
    const { first, last } = monthBounds(berlinMonth());
    return { from: first, to: last, action: '', entityType: '', actorId: '', entityId: '' };
  });
  const [items, setItems] = useState<AuditEntryItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [summary, setSummary] = useState<AuditSummaryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string | null) => {
      const read = reads.begin('audit-entries', true);
      setLoading(true);
      setError(null);
      try {
        const page = await read.request(
          pagePath(auditEntriesPath(filter), cursor),
          AuditEntriesResultSchema,
        );
        if (!read.isCurrent()) return;
        setItems((previous) => (cursor && previous ? mergePage(previous, page.items) : page.items));
        setNextCursor(page.nextCursor);
      } catch (cause) {
        if (read.isCurrent()) setError(cause instanceof Error ? cause.message : t('requestFailed'));
      } finally {
        if (read.isCurrent()) {
          read.finish();
          setLoading(false);
        }
      }
    },
    [filter, reads, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const read = reads.begin('audit-summary', true);
    const params = new URLSearchParams({ from: filter.from, to: filter.to });
    read
      .request(`/v1/reports/audit-summary?${params.toString()}`, AuditSummaryReportSchema)
      .then((report) => read.isCurrent() && setSummary(report))
      // Not every role that may read entries may read the summary.
      .catch(() => read.isCurrent() && setSummary(null))
      .finally(() => read.finish());
  }, [filter.from, filter.to, reads]);

  return {
    filter,
    setFilter,
    /** Narrows the list to one person or object chosen in a row. */
    narrow: (part: Partial<AuditFilter>) => setFilter((current) => ({ ...current, ...part })),
    items,
    hasMore: nextCursor !== null,
    loadMore: () => load(nextCursor),
    summary,
    loading,
    error,
  };
}
