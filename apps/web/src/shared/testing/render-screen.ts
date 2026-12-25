/** Renders a screen to markup with the German texts; a missing message fails the test. */
import { createElement, type ReactElement } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect } from 'vitest';
import de from '../../messages/de.json';

export function renderScreen(element: ReactElement): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'de',
      messages: de,
      timeZone: 'Europe/Berlin',
      onError: (error: Error) => {
        throw error;
      },
      children: element,
    }),
  );
}

/** What people read and hear must hold neither a timestamp nor a database id. */
export function expectReadable(markup: string) {
  const labels = [...markup.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1]);
  const text = `${markup.replace(/<[^>]*>/g, ' ')} ${labels.join(' ')}`;
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(text).not.toMatch(/\bc[a-z0-9]{24}\b/);
}

export function collection<T>(items: T[]) {
  return {
    phase: 'ready' as const,
    data: { items, nextCursor: null },
    refreshing: false,
    error: null,
    load: async () => {},
    more: async () => {},
  };
}
