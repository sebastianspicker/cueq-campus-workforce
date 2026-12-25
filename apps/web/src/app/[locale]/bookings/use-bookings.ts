'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  BookingPageSchema,
  BookingRequestResponseSchema,
  BookingSchema,
  WorkflowInstanceSchema,
  type Booking,
} from '@cueq/contracts';
import { useSearchParams } from 'next/navigation';
import type { useTranslations } from 'next-intl';
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import type { ApiResponseSchema } from '../../../platform/http/api-client';
import { useApiContext } from '../../../platform/http/api-context';
import { mergePage, pagePath } from '../../../shared/workspace/cursor-pages';
import { useReadRequests } from '../../../shared/workspace/use-read-requests';

type TranslationFn = ReturnType<typeof useTranslations>;

export interface CorrectionInput {
  startTime?: string;
  endTime?: string;
  timeTypeId?: string;
  reason: string;
}

export interface MissingBookingInput {
  startTime: string;
  endTime: string;
  timeTypeId: string;
  reason: string;
}

export interface OvertimeInput {
  /** Hours on top of approved ones, which only HR may file. */
  supplement?: boolean;
  periodStart: string;
  periodEnd: string;
  overtimeHours: number;
  reason: string;
}

export function useBookings(t: TranslationFn) {
  const { apiRequest } = useApiContext();
  const reads = useReadRequests(apiRequest);
  const linked = useSearchParams().get('booking');
  const session = useOptionalSessionContext();
  const assignmentId = session?.assignmentId ?? null;
  const [items, setItems] = useState<Booking[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback(
    (cause: unknown) => setError(cause instanceof Error ? cause.message : t('requestFailed')),
    [t],
  );

  const load = useCallback(
    async (cursor?: string | null) => {
      const read = reads.begin('bookings', true);
      setLoading(true);
      try {
        const page = await read.request(pagePath('/v1/bookings/me', cursor), BookingPageSchema);
        if (!read.isCurrent()) return;
        setItems((previous) => (cursor && previous ? mergePage(previous, page.items) : page.items));
        setNextCursor(page.nextCursor);
      } catch (cause) {
        if (read.isCurrent()) fail(cause);
      } finally {
        if (read.isCurrent()) {
          read.finish();
          setLoading(false);
        }
      }
    },
    [fail, reads],
  );

  useEffect(() => {
    if (!assignmentId) return;
    setError(null);
    void load();
  }, [assignmentId, load]);

  // The week plan links here with the booking to correct, which may be older than the first page.
  useEffect(() => {
    if (!assignmentId || !linked) return;
    const read = reads.begin('linked-booking', true);
    read
      .request(`/v1/bookings/${encodeURIComponent(linked)}`, BookingSchema)
      .then((booking) => read.isCurrent() && setSelected(booking))
      .catch((cause: unknown) => read.isCurrent() && fail(cause))
      .finally(() => read.finish());
  }, [assignmentId, fail, linked, reads]);

  async function send<T>(
    path: string,
    body: object,
    schema: ApiResponseSchema<T>,
    success: (answer: T) => string,
  ): Promise<boolean> {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const answer = await apiRequest(path, schema, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setMessage(success(answer));
      return true;
    } catch (cause) {
      fail(cause);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return {
    items,
    selected,
    select: setSelected,
    hasMore: nextCursor !== null,
    loadMore: () => {
      setError(null);
      return load(nextCursor);
    },
    loading,
    saving,
    message,
    error,
    requestCorrection: async (input: CorrectionInput) => {
      if (!selected) return;
      const sent = await send(
        '/v1/workflows/booking-corrections',
        { bookingId: selected.id, assignmentId: selected.assignmentId, ...input },
        BookingRequestResponseSchema,
        ({ lockedPeriod }) => t(lockedPeriod ? 'sentLockedMonth' : 'correctionSent'),
      );
      if (sent) setSelected(null);
    },
    requestMissing: (input: MissingBookingInput) =>
      send(
        '/v1/workflows/missing-bookings',
        { personId: session?.profile?.id, ...input },
        BookingRequestResponseSchema,
        ({ lockedPeriod }) => t(lockedPeriod ? 'sentLockedMonth' : 'missingSent'),
      ),
    mayAddSupplement: session?.profile?.role === 'HR' || session?.profile?.role === 'ADMIN',
    requestOvertime: (input: OvertimeInput) =>
      send(
        '/v1/workflows/overtime-approvals',
        { personId: session?.profile?.id, ...input },
        WorkflowInstanceSchema,
        () => t('overtimeSent'),
      ),
  };
}
