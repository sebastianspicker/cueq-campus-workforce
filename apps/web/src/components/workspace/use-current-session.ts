'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { UserProfileSchema } from '@cueq/contracts';
import { ApiRequestError } from '../../platform/http/api-client';
import type { useApiContext } from '../../platform/http/api-context';
import type { MeProfile, SessionPhase, SessionState, WorkspaceMessages } from './types';

export const SessionContext = createContext<SessionState | null>(null);

export function useSessionContext(): SessionState {
  const value = useContext(SessionContext);
  if (!value) {
    throw new Error('useSessionContext must be used within AppWorkspace.');
  }
  return value;
}

export function useOptionalSessionContext(): SessionState | null {
  return useContext(SessionContext);
}

function failurePhase(): SessionPhase {
  return typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'error';
}

export function sessionLabelFor(phase: SessionPhase, messages: WorkspaceMessages): string {
  const labels: Record<SessionPhase, string> = {
    loading: messages.sessionLoading,
    ready: messages.sessionReady,
    offline: messages.sessionOffline,
    error: messages.sessionError,
  };
  return labels[phase];
}

interface CurrentProfileRequest {
  apiRequest: ReturnType<typeof useApiContext>['apiRequest'];
  signal: AbortSignal;
  isCurrent: () => boolean;
  onReady: (profile: MeProfile) => void;
  onFailure: (rejected: boolean) => void;
}

async function requestCurrentProfile({
  apiRequest,
  signal,
  isCurrent,
  onReady,
  onFailure,
}: CurrentProfileRequest): Promise<void> {
  try {
    const nextProfile = await apiRequest('/v1/me', UserProfileSchema, { signal });
    if (isCurrent()) {
      onReady(nextProfile);
    }
  } catch (cause) {
    const aborted = cause instanceof DOMException && cause.name === 'AbortError';
    if (isCurrent() && !aborted) {
      onFailure(cause instanceof ApiRequestError && [401, 403].includes(cause.status));
    }
  }
}

/** Loads /v1/me for navigation UX; clears prior identity when credentials change. */
export function useCurrentSession(
  apiRequest: ReturnType<typeof useApiContext>['apiRequest'],
  key: string,
) {
  // A profile is only valid for the exact API endpoint and credentials that produced it.
  const [loaded, setLoaded] = useState<{ key: string; profile: MeProfile; at: number } | null>(
    null,
  );
  const [phase, setPhase] = useState<SessionPhase>('loading');
  const [refreshNonce, setRefreshNonce] = useState(0);
  const refresh = useCallback(() => setRefreshNonce((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let requestIsCurrent = true;
    // Same credentials: keep the profile, so a short outage leaves open forms alone.
    setLoaded((previous) => (previous?.key === key ? previous : null));
    if (failurePhase() === 'offline') {
      setPhase('offline');
      return;
    }

    setPhase('loading');
    void requestCurrentProfile({
      apiRequest,
      signal: controller.signal,
      isCurrent: () => requestIsCurrent,
      onReady: (profile) => {
        setLoaded({ key, profile, at: Date.now() });
        setPhase('ready');
      },
      onFailure: (rejected) => {
        if (rejected) setLoaded(null);
        setPhase(failurePhase());
      },
    });
    return () => {
      requestIsCurrent = false;
      controller.abort();
    };
  }, [apiRequest, key, refreshNonce]);

  useEffect(() => {
    const handleOffline = () => setPhase('offline');
    const handleOnline = () => refresh();
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [refresh]);

  const current = loaded?.key === key ? loaded : null;
  return {
    profile: current?.profile ?? null,
    phase,
    lastSuccessfulAt: current?.at ?? null,
    refresh,
  };
}
