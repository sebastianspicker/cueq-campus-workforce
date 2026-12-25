import Link from 'next/link';
import { LoadingSpinner } from '../LoadingSpinner';
import type { SessionPhase, WorkspaceMessages } from './types';

export function SignInNotice({
  phase,
  locale,
  messages,
  retry,
}: {
  phase: SessionPhase;
  locale: string;
  messages: WorkspaceMessages;
  retry: () => void;
}) {
  if (phase === 'loading') return <LoadingSpinner label={messages.sessionLoading} />;
  if (phase === 'offline') {
    return (
      <>
        <h1>{messages.sessionOffline}</h1>
        <button type="button" className="cq-space-top-sm" onClick={retry}>
          {messages.sessionRetry}
        </button>
      </>
    );
  }
  return (
    <>
      <h1>{messages.signInTitle}</h1>
      <p className="cq-space-top-xs">{messages.signInHint}</p>
      <p className="cq-space-top-sm">
        <Link className="cq-btn-primary" href={`/${locale}/settings`}>
          {messages.signIn}
        </Link>
      </p>
    </>
  );
}
