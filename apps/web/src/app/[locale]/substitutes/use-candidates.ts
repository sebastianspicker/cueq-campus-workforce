'use client';

import { useCallback, useEffect, useState } from 'react';
import { WorkflowDelegationCandidateListSchema } from '@cueq/contracts';
import { useApiContext } from '../../../platform/http/api-context';
import { KINDS, type Candidates } from './substitute-logic';

/** The API answers per kind of request, with names only. */
export function useCandidates(delegatorId: string) {
  const { apiRequest } = useApiContext();
  const [loaded, setLoaded] = useState<{ delegatorId: string; people: Candidates | null }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!delegatorId) return;
    let current = true;
    setLoaded(undefined);
    const ask = (kind: (typeof KINDS)[number] | 'ALL') => {
      const query = new URLSearchParams({ delegatorId });
      if (kind !== 'ALL') query.set('workflowType', kind);
      return apiRequest(
        `/v1/workflows/delegations/candidates?${query.toString()}`,
        WorkflowDelegationCandidateListSchema,
      ).then((people) => [kind, people] as const);
    };
    Promise.all((['ALL', ...KINDS] as const).map(ask)).then(
      (lists) =>
        current && setLoaded({ delegatorId, people: Object.fromEntries(lists) as Candidates }),
      () => current && setLoaded({ delegatorId, people: null }),
    );
    return () => {
      current = false;
    };
  }, [apiRequest, delegatorId, attempt]);
  const answer = loaded?.delegatorId === delegatorId ? loaded : undefined;
  return {
    people: answer?.people ?? null,
    failed: answer ? answer.people === null : false,
    reload: useCallback(() => setAttempt((count) => count + 1), []),
  };
}
