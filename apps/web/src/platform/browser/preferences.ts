'use client';

import { useSyncExternalStore } from 'react';

export const THEME_PREFERENCE_SLOT = 'cq-theme';
export const PAGE_SIZE_PREFERENCE_SLOT = 'cq-page-size';
/** List page size when Settings was never saved; matches the API's default `limit`. */
export const DEFAULT_PAGE_SIZE = '50';

const CHANGED = 'cq-preference';

export type ThemePreference = 'system' | 'light' | 'dark';

export function getStoredPreference(key: string, fallback: string): string {
  if (typeof window === 'undefined') {
    return fallback;
  }

  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function setStoredPreference(key: string, value: string) {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    localStorage.setItem(key, value);
  } catch {}
  window.dispatchEvent(new Event(CHANGED));
}

/** The stored value, kept in step between all places that show or change it. */
export function useStoredPreference(key: string, fallback: string): string {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener(CHANGED, notify);
      window.addEventListener('storage', notify);
      return () => {
        window.removeEventListener(CHANGED, notify);
        window.removeEventListener('storage', notify);
      };
    },
    () => getStoredPreference(key, fallback),
    () => fallback,
  );
}

export function applyThemePreference(theme: string) {
  if (typeof document === 'undefined') {
    return;
  }

  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme === 'system' ? '' : theme;
}

export function toggleThemePreference(): ThemePreference {
  const stored = getStoredPreference(THEME_PREFERENCE_SLOT, 'system');
  const resolved =
    stored === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : stored;
  const next: ThemePreference = resolved === 'dark' ? 'light' : 'dark';
  setStoredPreference(THEME_PREFERENCE_SLOT, next);
  applyThemePreference(next);
  return next;
}
