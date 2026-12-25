import { CreateCapabilityGrantSchema, type NamedCapabilityGrant } from '@cueq/contracts';
import { berlinInstant } from '../../../shared/time/calendar-defaults';

export type GrantState = 'active' | 'planned' | 'expired' | 'revoked';

export function grantState(
  grant: Pick<NamedCapabilityGrant, 'activeFrom' | 'activeTo' | 'revokedAt'>,
  now: string,
): GrantState {
  if (grant.revokedAt) return 'revoked';
  if (grant.activeTo && grant.activeTo <= now) return 'expired';
  return grant.activeFrom > now ? 'planned' : 'active';
}

export interface GrantDraft {
  granteeId: string;
  granteeName: string;
  capability: string;
  scope: string;
  targetId: string;
  targetName: string;
  /** First and last day, in Berlin time; an empty last day means until revoked. */
  from: string;
  to: string;
  reason: string;
}

export const emptyGrant: GrantDraft = {
  granteeId: '',
  granteeName: '',
  capability: '',
  scope: '',
  targetId: '',
  targetName: '',
  from: '',
  to: '',
  reason: '',
};

const needsTarget = (scope: string) => ['PERSON', 'ORGANIZATION', 'PROJECT'].includes(scope);

export function grantPayload(draft: GrantDraft) {
  if (!draft.from) return null;
  const body = CreateCapabilityGrantSchema.safeParse({
    granteeId: draft.granteeId,
    capability: draft.capability,
    scope: draft.scope,
    targetId: needsTarget(draft.scope) ? draft.targetId : null,
    activeFrom: berlinInstant(draft.from, '00:00'),
    activeTo: draft.to ? berlinInstant(draft.to, '23:59') : null,
    reason: draft.reason.trim(),
  });
  return body.success ? body.data : null;
}

export const rightKey = (capability: string) => capability.replace('.', '_');
