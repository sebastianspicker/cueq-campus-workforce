import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { collection, expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import TasksPage from './page';
import { isOverdue } from './task-logic';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeCollection: () =>
    collection([
      {
        id: id(1),
        title: 'Schlüssel ausgeben',
        description: '',
        personName: 'Ada Byron',
        responsibleName: 'IT-Service',
        blockedByTitles: [],
        status: 'OPEN',
        dueDate: '2020-03-09',
      },
    ]),
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
}));

it('says whom a task is about, until when and that it is overdue', () => {
  const markup = renderScreen(createElement(TasksPage));
  expectReadable(markup);
  expect(markup).toContain('Für Ada Byron');
  expect(markup).toContain('Überfällig, war fällig am 9. März 2020');
  expect(markup).toContain('Aufgabe „Schlüssel ausgeben“ abschließen');
});

it('counts a task as overdue only after its day and while open', () => {
  expect(isOverdue({ status: 'OPEN', dueDate: '2026-03-09' }, '2026-03-09')).toBe(false);
  expect(isOverdue({ status: 'OPEN', dueDate: '2026-03-09' }, '2026-03-10')).toBe(true);
  expect(isOverdue({ status: 'DONE', dueDate: '2026-03-09' }, '2026-03-10')).toBe(false);
});
