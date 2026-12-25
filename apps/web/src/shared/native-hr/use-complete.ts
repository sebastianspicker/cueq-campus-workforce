'use client';

import { useEffect } from 'react';

/** Loads every page of a list that is short and only makes sense as a whole. */
export function useComplete(resource: {
  data: { nextCursor: string | null } | null;
  refreshing: boolean;
  error: string | null;
  more: () => Promise<unknown>;
}): boolean {
  const { data, refreshing, error, more } = resource;
  const pending = Boolean(data?.nextCursor) && !error;
  useEffect(() => {
    if (pending && !refreshing) void more();
  }, [pending, refreshing, more]);
  return data !== null && !pending;
}
