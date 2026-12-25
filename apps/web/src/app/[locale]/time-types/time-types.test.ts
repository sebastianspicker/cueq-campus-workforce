import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import TimeTypesPage from './page';

const type = (n: number, code: string, isActive: boolean) => ({
  id: `c${String(n).padStart(24, '0')}`,
  code,
  name: `Art ${n}`,
  nameEn: null,
  category: n === 1 ? 'WORK' : 'PAUSE',
  isActive,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeResource: () => ({
    phase: 'ready',
    error: null,
    refreshing: false,
    load: async () => {},
    data: [type(1, 'WORK', true), type(2, 'LUNCH', true), type(3, 'OLD', false)],
  }),
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
}));

it('offers HR to switch every type except those cueq books itself', () => {
  const markup = renderScreen(createElement(TimeTypesPage), { role: 'HR' });
  expectReadable(markup);
  expect(markup).not.toContain('Art 1 abschalten');
  expect(markup).toContain('Art 2 abschalten');
  expect(markup).toContain('Art 3 einschalten');
  expect(markup).toContain('cueq sie selbst bucht');
  expect(markup).toContain('Zählt nicht als Arbeitszeit.');
});

it('shows nothing to others', () => {
  const markup = renderScreen(createElement(TimeTypesPage), { role: 'TEAM_LEAD' });
  expect(markup).not.toContain('<form');
  expect(markup).not.toContain('Art 1');
});
