'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  BookingSchema,
  LeaveBalanceSchema,
  WeekPlanSchema,
  type LeaveBalance,
  type WeekPlan,
} from '@cueq/contracts';
import type { useTranslations } from 'next-intl';
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import { useApiContext } from '../../../platform/http/api-context';
import { useReadRequests } from '../../../shared/workspace/use-read-requests';

type TranslationFn = ReturnType<typeof useTranslations>;

const errorText = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

/** Loads the week that contains `date` (default: today) and books coming and going. */
export function useWeek(t: TranslationFn) {
  const { apiRequest } = useApiContext();
  const reads = useReadRequests(apiRequest);
  const assignmentId = useOptionalSessionContext()?.assignmentId ?? null;
  const [date, setDate] = useState<string | null>(null);
  const [plan, setPlan] = useState<WeekPlan | null>(null);
  /** Server clock minus device clock, so a wrong device clock never moves a booking. */
  const [clockOffset, setClockOffset] = useState(0);
  const [leave, setLeave] = useState<LeaveBalance | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<boolean> => {
    const read = reads.begin('week', true);
    setLoading(true);
    try {
      const next = await read.request(
        date ? `/v1/dashboard/week?date=${date}` : '/v1/dashboard/week',
        WeekPlanSchema,
      );
      if (!read.isCurrent()) return true;
      setPlan(next);
      setError(null);
      setClockOffset(Date.parse(next.now) - Date.now());
      return true;
    } catch (cause) {
      if (read.isCurrent()) setError(errorText(cause, t('requestFailed')));
      return false;
    } finally {
      if (read.isCurrent()) {
        read.finish();
        setLoading(false);
      }
    }
  }, [date, reads, t]);

  useEffect(() => {
    if (!assignmentId) return;
    setError(null);
    void load();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => document.removeEventListener('visibilitychange', refreshWhenVisible);
  }, [assignmentId, load]);

  const year = plan?.today.slice(0, 4);
  useEffect(() => {
    if (!assignmentId || !year) return;
    const read = reads.begin('leave', true);
    read
      .request(`/v1/leave-balance/me?year=${year}`, LeaveBalanceSchema)
      .then((balance) => read.isCurrent() && setLeave(balance))
      // The week stays usable without the leave account; the row says that it is missing.
      .catch(() => read.isCurrent() && setLeave(null))
      .finally(() => read.finish());
  }, [assignmentId, reads, year]);

  async function save(path: string, body: object, success: string) {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(path, BookingSchema, { method: 'POST', body: JSON.stringify(body) });
      if (await load()) setMessage(success);
    } catch (cause) {
      // Another device may have booked in the meantime. Loading clears errors, so it goes first.
      await load();
      setError(errorText(cause, t('requestFailed')));
    } finally {
      setSaving(false);
    }
  }

  async function clockIn() {
    if (!plan?.clockInTimeTypeId) {
      setError(t('clockInTypeMissing'));
      return;
    }
    await save(
      '/v1/bookings',
      {
        personId: plan.personId,
        timeTypeId: plan.clockInTimeTypeId,
        startTime: new Date(Date.now() + clockOffset).toISOString(),
        source: 'WEB',
      },
      t('clockInSuccess'),
    );
  }

  async function clockOut() {
    if (plan?.running) {
      await save(`/v1/bookings/${plan.running.id}/end`, {}, t('clockOutSuccess'));
    }
  }

  return {
    assignmentId,
    plan,
    clockOffset,
    leave,
    loading,
    saving,
    message,
    error,
    show: setDate,
    reload: load,
    clockIn,
    clockOut,
  };
}
