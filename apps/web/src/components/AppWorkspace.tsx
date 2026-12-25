'use client';

/** Authenticated application shell that loads session profile data for navigation UX; API authorization remains authoritative. */

import { useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { ScopedApiProvider, useApiContext } from '../platform/http/api-context';
import { createAssignmentRequest } from '../platform/http/assignment-request';
import {
  useAssignmentContext,
  type AssignmentContextState,
} from './workspace/use-assignment-context';
import type { ApiRequest } from '../platform/http/api-client';
import { useWaiting } from './workspace/use-waiting';
import { ErrorBoundary } from './ErrorBoundary';
import { SignInNotice } from './workspace/SignInNotice';
import { AssignmentGate } from './workspace/AssignmentGate';
import { needsAssignment } from './workspace/assignment-selection';
import {
  SessionContext,
  useCurrentSession,
  useOptionalSessionContext,
  useSessionContext,
  WorkspaceChrome,
  type AppWorkspaceProps,
  type SessionState,
} from './workspace';

export type { SessionState, AppWorkspaceProps };
export { useSessionContext, useOptionalSessionContext };

export function AppWorkspace({ children, locale, altLocale, messages }: AppWorkspaceProps) {
  const pathname = usePathname();
  const { apiRequest, connectionKey } = useApiContext();
  const { profile, phase, lastSuccessfulAt, refresh } = useCurrentSession(
    apiRequest,
    connectionKey,
  );

  const onSettings = pathname === `/${locale}/settings`;
  const identity = `${connectionKey}|${profile?.id ?? ''}`;
  const assignment = useAssignmentContext(apiRequest, identity, profile !== null);
  const { waiting, request } = useWaiting(apiRequest, profile?.id ?? null, pathname);
  const scopedRequest = useMemo(
    () =>
      createAssignmentRequest(
        request,
        assignment.selectedId,
        profile?.id ?? null,
        messages.assignmentRequired,
      ),
    [request, assignment.selectedId, profile?.id, messages.assignmentRequired],
  );

  const assignmentLabel =
    assignment.items.length > 1
      ? (assignment.items.find(({ id }) => id === assignment.selectedId)?.label ?? null)
      : null;
  const session = useMemo<SessionState>(
    () => ({
      phase,
      profile,
      lastSuccessfulAt,
      refresh,
      assignmentId: assignment.selectedId,
      assignmentLabel,
    }),
    [lastSuccessfulAt, phase, profile, refresh, assignment.selectedId, assignmentLabel],
  );

  return (
    <SessionContext.Provider value={session}>
      <a className="cq-skip-link" href="#main-content">
        {messages.skipLink}
      </a>
      <WorkspaceChrome
        locale={locale}
        altLocale={altLocale}
        pathname={pathname}
        messages={messages}
        phase={phase}
        profile={profile}
        refresh={refresh}
        assignment={assignment}
        waiting={waiting}
      >
        <ErrorBoundary
          key={onSettings ? 'settings' : `${identity}|${assignment.selectedId ?? ''}`}
          fallbackTitle={messages.errorTitle}
          fallbackAction={messages.errorRetry}
        >
          <PageContent
            {...{ locale, pathname, messages, phase, profile, refresh, assignment }}
            apiRequest={scopedRequest}
          >
            {children}
          </PageContent>
        </ErrorBoundary>
      </WorkspaceChrome>
    </SessionContext.Provider>
  );
}

/** The page itself, or what has to happen before it can be shown. */
function PageContent({
  locale,
  pathname,
  messages,
  phase,
  profile,
  refresh,
  assignment,
  apiRequest,
  children,
}: Pick<AppWorkspaceProps, 'locale' | 'messages' | 'children'> &
  Pick<SessionState, 'phase' | 'profile' | 'refresh'> & {
    pathname: string;
    assignment: AssignmentContextState;
    apiRequest: ApiRequest;
  }) {
  if (!profile && pathname !== `/${locale}/settings`)
    return <SignInNotice phase={phase} locale={locale} messages={messages} retry={refresh} />;
  if (profile && !assignment.selectedId && needsAssignment(pathname, locale, profile.role))
    return <AssignmentGate context={assignment} messages={messages} />;
  return <ScopedApiProvider apiRequest={apiRequest}>{children}</ScopedApiProvider>;
}
