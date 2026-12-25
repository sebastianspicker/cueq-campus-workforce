/**
 * One entry per kind of message: the page it is about. Its sentence is `pages.inbox.kinds.<code>`,
 * with the title of the thing as `{title}`. A kind that is not listed gets a general sentence.
 */
type Page = 'tasks' | 'documents' | 'roster' | 'approvals' | 'team-calendar';
export const KINDS: Record<string, Page> = {
  TASK_ASSIGNED: 'tasks',
  TASK_DUE: 'tasks',
  DOCUMENT_EXPIRING: 'documents',
  ROSTER_PUBLISHED: 'roster',
  ROSTER_CHANGED: 'roster',
  ROSTER_ABSENCE_CONFLICT: 'roster',
  ROSTER_REST_CONFLICT: 'roster',
  SHIFT_SWAP_CONSENT_REQUESTED: 'roster',
  SHIFT_SWAP_DECLINED: 'roster',
  SHIFT_SWAP_APPROVED: 'roster',
  SHIFT_SWAP_REJECTED: 'roster',
  WORKFLOW_ASSIGNED: 'approvals',
  WORKFLOW_APPROVED: 'approvals',
  WORKFLOW_REJECTED: 'approvals',
  SICKNESS_REPORTED: 'team-calendar',
};

/** The page of a message, opened at the thing it is about where the page can do that. */
export function linkTo(locale: string, messageCode: string, resourceId: string): string | null {
  const page = KINDS[messageCode];
  if (!page) return null;
  const query =
    page === 'approvals'
      ? `?request=${resourceId}`
      : messageCode === 'ROSTER_ABSENCE_CONFLICT' || messageCode === 'ROSTER_REST_CONFLICT'
        ? `?roster=${resourceId}`
        : '';
  return `/${locale}/${page}${query}`;
}
