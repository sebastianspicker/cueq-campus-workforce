/** Renders screen parts to static markup for tests: German texts, a chosen role, no network. */
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect } from 'vitest';
import type { UserProfile } from '@cueq/contracts';
import { SessionContext } from '../../components/workspace';
import messages from '../../messages/de.json';
import { ApiProvider } from '../../platform/http/api-context';

export const OWN_ID = 'c00000000000000000000001';

export function renderScreen(
  element: ReactElement,
  {
    role = 'EMPLOYEE',
    capabilities = [],
  }: Partial<Pick<UserProfile, 'role' | 'capabilities'>> = {},
): string {
  const profile = { id: OWN_ID, role, capabilities, supervises: false } as UserProfile;
  const session = {
    phase: 'ready' as const,
    profile,
    lastSuccessfulAt: null,
    refresh: async () => {},
    assignmentId: null,
  };
  const tree = createElement(
    ApiProvider,
    null,
    createElement(SessionContext.Provider, { value: session as never }, element),
  );
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'de',
      messages,
      timeZone: 'Europe/Berlin',
      onError: (error) => {
        throw error;
      },
      children: tree,
    }),
  );
}

/** No ISO timestamp, no ISO day and no database id in what people read. */
export function expectReadable(markup: string) {
  const text = markup.replace(/<[^>]*>/gu, ' ');
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/u);
  expect(text).not.toMatch(/\bc[a-z0-9]{20,}\b/u);
}
