'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { SafeApiErrorPayload } from '@cueq/contracts';
import { useApiContext } from '../../platform/http/api-context';
import { ApiRequestError, type ApiResponseSchema } from '../../platform/http/api-client';
import { useReadRequests } from '../workspace/use-read-requests';
import { mergePage, pagePath } from '../workspace/cursor-pages';

export type NativePhase = 'loading' | 'ready' | 'error' | 'restricted' | 'unavailable';

function nativeFailure(cause: unknown): NativePhase {
  if (cause instanceof ApiRequestError) {
    if (cause.status === 401 || cause.status === 403) return 'restricted';
    if (cause.status === 503) return 'unavailable';
  }
  return 'error';
}
interface ResourceState<T> {
  path: string;
  data: T | null;
  phase: NativePhase;
  refreshing: boolean;
  error: string | null;
}

/** `phase` describes the first load; later loads keep the data and report through `error`. */
export function useNativeResource<T>(path: string, schema: ApiResponseSchema<T>) {
  const { apiRequest } = useApiContext();
  const reads = useReadRequests(apiRequest);
  const initial = { path, data: null, phase: 'loading' as const, refreshing: false, error: null };
  const [state, setState] = useState<ResourceState<T>>(initial);
  const load = useCallback(
    async (cursor?: string | null, merge?: (old: T, next: T) => T) => {
      const read = reads.begin('native-resource');
      setState((old) =>
        old.path === path && old.data
          ? { ...old, refreshing: true, error: null }
          : { path, data: null, phase: 'loading', refreshing: false, error: null },
      );
      try {
        const data = await read.request(pagePath(path, cursor), schema);
        if (read.isCurrent())
          setState((old) => ({
            path,
            data: merge && old.path === path && old.data ? merge(old.data, data) : data,
            phase: 'ready',
            refreshing: false,
            error: null,
          }));
      } catch (cause) {
        if (!read.isCurrent()) return;
        const error = cause instanceof Error ? cause.message : null;
        setState((old) =>
          old.path === path && old.data
            ? { ...old, refreshing: false, error }
            : { path, data: null, phase: nativeFailure(cause), refreshing: false, error },
        );
      } finally {
        read.finish();
      }
    },
    [path, schema, reads],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const { data, phase, refreshing, error } = state.path === path ? state : initial;
  return { data, phase, refreshing, error, load };
}
export function useNativeCollection<T extends { id: string }>(
  path: string,
  schema: ApiResponseSchema<{ items: T[]; nextCursor: string | null }>,
) {
  const resource = useNativeResource(path, schema);
  return {
    ...resource,
    more: () =>
      resource.data?.nextCursor
        ? resource.load(resource.data.nextCursor, (old, next) => ({
            ...next,
            items: mergePage(old.items, next.items),
          }))
        : Promise.resolve(),
  };
}
const NO_FIELDS: ReadonlySet<string> = new Set();

/** Fields the API named in its answer. */
function refusedFields(payload: SafeApiErrorPayload | null): ReadonlySet<string> {
  const issues = payload?.issues;
  return issues?.length ? new Set(issues.map((issue) => issue.path)) : NO_FIELDS;
}

type Conflicts = NonNullable<SafeApiErrorPayload['conflicts']>;
const NO_CONFLICTS: Conflicts = [];
export type RecordConflicts = NonNullable<SafeApiErrorPayload['recordConflicts']>;
const NO_RECORD_CONFLICTS: RecordConflicts = [];

export function useNativeMutation() {
  const t = useTranslations('pages.nativeHr');
  const { apiRequest } = useApiContext();
  const reads = useReadRequests(apiRequest);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the API said about the last refusal. */
  const [refusal, setRefusal] = useState<SafeApiErrorPayload | null>(null);
  async function send<T>(
    path: string,
    init: RequestInit,
    schema: ApiResponseSchema<T>,
    after?: () => Promise<unknown>,
    failed?: (cause: unknown) => unknown,
  ): Promise<T | undefined> {
    const operation = reads.begin('native-mutation');
    setLoading(true);
    setMessage(null);
    setError(null);
    setRefusal(null);
    try {
      const result = await operation.request(path, schema, init);
      if (!operation.isCurrent()) return;
      if (
        result &&
        typeof result === 'object' &&
        'status' in result &&
        result.status === 'CONFLICT'
      )
        setError(t('conflict'));
      else setMessage(t('saved'));
      if (after) await after();
      return result;
    } catch (cause) {
      if (operation.isCurrent()) {
        setError(cause instanceof Error ? cause.message : t('error'));
        setRefusal(cause instanceof ApiRequestError ? cause.payload : null);
        await failed?.(cause);
      }
    } finally {
      if (operation.isCurrent()) {
        operation.finish();
        setLoading(false);
      }
    }
  }
  function save<T>(
    path: string,
    body: unknown,
    schema: ApiResponseSchema<T>,
    after?: () => Promise<unknown>,
    failed?: (cause: unknown) => unknown,
  ) {
    return send(path, { method: 'POST', body: JSON.stringify(body) }, schema, after, failed);
  }
  return {
    save,
    send,
    loading,
    message,
    error,
    refused: useMemo(() => refusedFields(refusal), [refusal]),
    conflicts: refusal?.conflicts ?? NO_CONFLICTS,
    recordConflicts: refusal?.recordConflicts ?? NO_RECORD_CONFLICTS,
  };
}
