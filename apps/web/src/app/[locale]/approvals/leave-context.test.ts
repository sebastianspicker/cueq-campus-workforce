import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import type { WorkflowInboxItem } from '@cueq/contracts';
import { expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import { LeaveContext } from './leave-context';

const answers = vi.hoisted(() => ({ visible: true, failed: false }));
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeResource: (path: string) => {
    if (path.endsWith('/planning-conflicts'))
      return {
        data: { unitCalendarVisible: answers.visible, shifts: [], onCallRotations: [] },
        error: null,
      };
    if (answers.failed) return { data: null, error: 'Fehler' };
    return {
      data: [
        {
          id: 'a',
          personId: 'other',
          personName: 'Ben Stand',
          startDate: '2026-04-07',
          endDate: '2026-04-08',
          status: 'APPROVED',
        },
      ],
      error: null,
    };
  },
}));

const show = (endDate = '2026-04-10') =>
  renderScreen(
    createElement(LeaveContext, {
      item: { requesterId: 'r', entityId: 'e' } as WorkflowInboxItem,
      facts: {
        type: 'LEAVE_REQUEST',
        absenceType: 'SPECIAL_LEAVE',
        startDate: '2026-04-07',
        endDate,
        days: 4,
        takesDaysBack: null,
      },
    }),
  );

it('names who is away only when the calendar covers the unit, and says why otherwise', () => {
  answers.visible = true;
  answers.failed = false;
  expect(show()).toContain('Ben Stand');
  expectReadable(show());
  expect(show('2026-09-30')).toContain('über 93 Tage');
  answers.failed = true;
  expect(show()).toContain('Konnte nicht geladen werden.');
  answers.visible = false;
  answers.failed = false;
  expect(show()).toContain('Der Kalender dieser Einheit ist für Sie nicht sichtbar.');
  expect(show()).not.toContain('Ben Stand');
});
