'use client';

/** How much waits for the signed-in person; read again on every page change and after every change. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { InboxWaitingSchema, type InboxWaiting } from '@cueq/contracts';
import type { ApiRequest } from '../../platform/http/api-client';

const NOTHING: InboxWaiting = { requests: 0, messages: 0 };

/** Reports every request that changed something, whichever page sent it. */
export function reportingWrites(request: ApiRequest, onWrite: () => void): ApiRequest {
  return async (path, schema, init) => {
    const answer = await request(path, schema, init);
    if (init?.method && init.method !== 'GET') onWrite();
    return answer;
  };
}

export function useWaiting(apiRequest: ApiRequest, personId: string | null, pathname: string) {
  const [waiting, setWaiting] = useState(NOTHING);
  const [writes, setWrites] = useState(0);
  const onWrite = useCallback(() => setWrites((count) => count + 1), []);
  const request = useMemo(() => reportingWrites(apiRequest, onWrite), [apiRequest, onWrite]);

  useEffect(() => {
    if (!personId) {
      setWaiting(NOTHING);
      return;
    }
    let current = true;
    apiRequest('/v1/inbox/waiting', InboxWaitingSchema).then(
      (answer) => {
        if (current) setWaiting(answer);
      },
      // A count is only a hint: the pages themselves say when something cannot be loaded.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [apiRequest, personId, pathname, writes]);

  return { waiting, request };
}
