import type { WorkflowDelegationCandidate, WorkflowInboxItem } from '@cueq/contracts';
import { ApiRequestError } from '../../../platform/http/api-client';

/** Who may take over is asked for the person the request waits for, for this kind of request. */
export function handOverPath(
  item: Pick<WorkflowInboxItem, 'approverId' | 'type'>,
  selfId: string,
): string {
  const query = new URLSearchParams({
    delegatorId: item.approverId ?? selfId,
    workflowType: item.type,
  });
  return `/v1/workflows/delegations/candidates?${query}`;
}

/** Neither oneself nor anybody the request is from or about can be given it. */
export function handOverChoices(
  candidates: WorkflowDelegationCandidate[],
  item: Pick<WorkflowInboxItem, 'requesterId' | 'subjectPersonId' | 'facts'>,
  selfId: string,
): WorkflowDelegationCandidate[] {
  const takesOver = item.facts?.type === 'SHIFT_SWAP' ? item.facts.to.id : null;
  const barred = new Set([selfId, item.requesterId, item.subjectPersonId, takesOver]);
  return candidates.filter((candidate) => !barred.has(candidate.id));
}

/** A conflict means that what is on the screen is out of date. */
export function isOutOfDate(cause: unknown): boolean {
  return cause instanceof ApiRequestError && cause.status === 409;
}
