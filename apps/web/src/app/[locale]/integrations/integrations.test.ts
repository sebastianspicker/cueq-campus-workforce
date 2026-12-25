import { createTranslator } from 'next-intl';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import de from '../../../messages/de.json';
import { expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import { lastContact } from './logic';
import IntegrationsPage from './page';
import { jobText } from './send-now';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const session = vi.hoisted(() => ({ role: 'EMPLOYEE' }));
vi.mock('../../../components/AppWorkspace', () => ({
  useSessionContext: () => ({ profile: session }),
}));
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeResource: (path: string) => ({
    phase: 'ready',
    error: null,
    refreshing: false,
    load: async () => {},
    data: path.includes('devices')
      ? [{ id: id(1), terminalId: 'T-01', name: 'Eingang', isActive: true, lastSeenAt: null }]
      : path.includes('endpoints')
        ? [
            {
              id: id(2),
              name: 'Lohn',
              url: 'https://example.org/hook',
              subscribedEvents: ['booking.created'],
              isActive: true,
            },
          ]
        : [],
  }),
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
}));

it('lets HR read and only administrators switch', () => {
  expect(renderScreen(createElement(IntegrationsPage))).not.toContain('<form');
  session.role = 'HR';
  const hr = renderScreen(createElement(IntegrationsPage));
  expectReadable(hr);
  expect(hr).toContain('Noch nie');
  expect(hr).toContain('Meldet: Buchung angelegt');
  expect(hr).not.toContain('Deaktivieren');
  expect(hr).not.toContain('Terminal registrieren');
  expect(hr).not.toContain('Jetzt senden');
  session.role = 'ADMIN';
  const admin = renderScreen(createElement(IntegrationsPage));
  expect(admin).toContain('Lohn deaktivieren');
  expect(admin).toContain('Terminal registrieren');
  expect(admin).toContain('Jetzt senden');
});

it('says the last contact in words', () => {
  const now = Date.parse('2026-03-09T10:00:00Z');
  expect(lastContact('2026-03-09T09:57:00Z', 'de', now)).toBe('vor 3 Minuten');
  expect(lastContact('2026-03-07T09:57:00Z', 'de', now)).toBe('vorgestern');
  expect(lastContact(null, 'de', now)).toBeNull();
});

it('says in words how far a dispatch is', () => {
  const t = createTranslator({ locale: 'de', messages: de, namespace: 'pages.integrations' });
  const job = { total: 3, processed: 1, delivered: 2, failed: 1, skipped: 0 };
  const say = (status: string, total = 3) =>
    jobText(t as never, { ...job, status, total, configurationFaults: 0 } as never);

  expect(say('PENDING')).toContain('vorgemerkt');
  expect(say('RUNNING')).toBe('Wird gesendet: 1 von 3.');
  expect(say('SUCCEEDED')).toContain('Zugestellt: 2. Fehlgeschlagen: 1.');
  expect(say('SUCCEEDED', 0)).toBe('Es wartete kein Ereignis auf den Versand.');
});
