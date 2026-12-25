'use client';

import { useState } from 'react';
import { NamedProfileChangePageSchema } from '@cueq/contracts';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';

export function useProfileChanges() {
  const [status, setStatus] = useState('');
  const resource = useNativeCollection(
    `/v1/personnel/changes${status ? `?status=${status}` : ''}`,
    NamedProfileChangePageSchema,
  );
  return { ...resource, status, setStatus };
}
