'use client';

/** Which list of requests is shown, and which request is open in it. */
import { useState } from 'react';
import {
  WorkflowInboxItemPageSchema,
  type UserProfile,
  type WorkflowInboxScope,
} from '@cueq/contracts';
import { useSearchParams } from 'next/navigation';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { inboxPath, requestScopes, type RequestFilter } from './request-scopes';

export function useRequests(profile: UserProfile) {
  const scopes = requestScopes(profile);
  const [scope, setScope] = useState<WorkflowInboxScope>(scopes[0] ?? 'MINE');
  const [filter, setFilter] = useState<RequestFilter>({ type: '', status: '', overdueOnly: false });
  const [selectedId, setSelectedId] = useState(useSearchParams().get('request'));
  const [message, setMessage] = useState<string | null>(null);
  const list = useNativeCollection(inboxPath(scope, filter), WorkflowInboxItemPageSchema);

  function open(id: string | null) {
    setMessage(null);
    setSelectedId(id);
  }
  return {
    scopes,
    scope,
    filter,
    setFilter,
    selectedId,
    message,
    list,
    open,
    show(next: WorkflowInboxScope) {
      setScope(next);
      open(null);
    },
    /** The open request stays visible with its result, even when it has left the list. */
    done(text: string) {
      setMessage(text);
      return list.load();
    },
  };
}
