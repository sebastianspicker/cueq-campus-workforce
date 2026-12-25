'use client';

import { PersonnelDirectoryPageSchema } from '@cueq/contracts';
import { useNativeCollection } from './use-native-resource';

/**
 * Whether the directory shows the reader anybody else. It answers without refusing, so an
 * unfiltered page is the only sign; two entries are enough to hold one who is not the reader.
 */
export function useDirectoryReach(ownId: string | null) {
  const { data, phase, load } = useNativeCollection(
    '/v1/personnel?limit=2',
    PersonnelDirectoryPageSchema,
  );
  const others = data?.items.some((person) => person.id !== ownId) ?? false;
  return { phase, others, load };
}
