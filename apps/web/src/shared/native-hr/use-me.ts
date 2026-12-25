'use client';

import type { HrCapability } from '@cueq/contracts';
import { useOptionalSessionContext } from '../../components/workspace';

/** Who is signed in, to decide what a screen offers; the API still checks every request. */
export function useMe() {
  const session = useOptionalSessionContext();
  const profile = session?.profile ?? null;
  return {
    id: profile?.id ?? null,
    role: profile?.role ?? null,
    assignmentId: session?.assignmentId ?? null,
    can: (capability: HrCapability) => profile?.capabilities.includes(capability) ?? false,
  };
}
