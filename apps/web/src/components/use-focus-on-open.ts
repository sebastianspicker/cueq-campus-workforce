'use client';

import { useEffect, useRef } from 'react';

/** Moves focus to the heading of a detail that was just opened, so that it is noticed. */
export function useFocusOnOpen<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => ref.current?.focus(), []);
  return ref;
}
