/** Which lists of requests a person may open; the first one with work in it comes first. */
import type { UserProfile, WorkflowInboxScope } from '@cueq/contracts';

export const REQUEST_TYPES = [
  'LEAVE_REQUEST',
  'BOOKING_CORRECTION',
  'OVERTIME_APPROVAL',
  'SHIFT_SWAP',
  'POST_CLOSE_CORRECTION',
] as const;
export const REQUEST_STATES = [
  'PENDING',
  'ESCALATED',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;

export function requestScopes({
  role,
  supervises,
}: Pick<UserProfile, 'role' | 'supervises'>): WorkflowInboxScope[] {
  if (role === 'HR' || role === 'ADMIN') return ['ASSIGNED', 'HR', 'MINE', 'ALL'];
  const decides = supervises || role === 'TEAM_LEAD' || role === 'SHIFT_PLANNER';
  return decides ? ['ASSIGNED', 'MINE'] : ['MINE'];
}

/** Empty means any. */
export interface RequestFilter {
  type: string;
  status: string;
  overdueOnly: boolean;
}

export function inboxPath(scope: WorkflowInboxScope, filter: RequestFilter): string {
  const query = new URLSearchParams({ scope });
  if (scope === 'ALL') {
    if (filter.type) query.set('type', filter.type);
    if (filter.status) query.set('status', filter.status);
    if (filter.overdueOnly) query.set('overdueOnly', 'true');
  }
  return `/v1/workflows/inbox?${query}`;
}
