import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { collection, expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import { linkTo } from './kinds';
import InboxPage from './page';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const message = (n: number, messageCode: string, title: string | null) => ({
  id: id(n),
  resourceType: 'LifecycleTask',
  resourceId: id(100 + n),
  messageCode,
  title,
  readAt: null,
  createdAt: '2026-03-09T07:00:00.000Z',
});
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeCollection: () =>
    collection([message(1, 'TASK_DUE', 'Schlüssel'), message(2, 'SOMETHING_NEW', null)]),
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
}));

it('writes each message as a sentence, including kinds it does not know', () => {
  const markup = renderScreen(createElement(InboxPage));
  expectReadable(markup);
  expect(markup).toContain('Diese Aufgabe ist fällig: Schlüssel');
  expect(markup).toContain('Als gelesen markieren: Diese Aufgabe ist fällig: Schlüssel');
  expect(markup).toContain('Es gibt eine neue Nachricht zu Ihren Vorgängen.');
});

it('opens the roster that a planner has to repair, and own shifts for a swap partner', () => {
  expect(linkTo('de', 'ROSTER_REST_CONFLICT', 'r1')).toBe('/de/roster?roster=r1');
  expect(linkTo('de', 'ROSTER_ABSENCE_CONFLICT', 'r1')).toBe('/de/roster?roster=r1');
  expect(linkTo('de', 'ROSTER_CHANGED', 'r1')).toBe('/de/roster');
  expect(linkTo('de', 'SHIFT_SWAP_APPROVED', 'w1')).toBe('/de/roster');
  expect(linkTo('de', 'WORKFLOW_APPROVED', 'w1')).toBe('/de/approvals?request=w1');
});
