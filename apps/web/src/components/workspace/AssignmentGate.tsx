'use client';

import { LoadingSpinner } from '../LoadingSpinner';
import { AssignmentSelector } from './AssignmentSelector';
import type { AssignmentContextState } from './use-assignment-context';
import type { WorkspaceMessages } from './types';

/** Stands in for a page about one appointment until it is known which one. */
export function AssignmentGate({
  context,
  messages,
}: {
  context: AssignmentContextState;
  messages: WorkspaceMessages;
}) {
  const { phase, items, nextCursor } = context;
  if (phase === 'loading' && !items.length)
    return <LoadingSpinner label={messages.assignmentLoading} />;
  if (phase === 'error')
    return (
      <>
        <h1>{messages.assignmentLabel}</h1>
        <p role="alert">{messages.assignmentError}</p>
        <button type="button" className="cq-space-top-sm" onClick={context.retry}>
          {messages.assignmentReload}
        </button>
      </>
    );
  if (!items.length && !nextCursor)
    return (
      <>
        <h1>{messages.assignmentLabel}</h1>
        <p role="status">{messages.assignmentNone}</p>
      </>
    );
  return (
    <>
      <h1>{messages.assignmentChooseTitle}</h1>
      <p className="cq-space-top-xs">
        {items.some((item) => item.active)
          ? messages.assignmentChooseHint
          : messages.assignmentInactiveHint}
      </p>
      <AssignmentSelector context={context} messages={messages} />
    </>
  );
}
