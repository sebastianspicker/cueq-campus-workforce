import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectReadable, OWN_ID, renderScreen } from '../../../shared/native-hr/screen-test';
import { collection } from '../../../shared/testing/render-screen';
import EmploymentPage from './page';

const data = vi.hoisted(() => ({ personId: '' }));
const OTHER = 'c00000000000000000000712';

const absence = (id: string, status: string, type: string) => ({
  id,
  personId: OTHER,
  assignmentId: 'c00000000000000000000711',
  type,
  startDate: '2026-07-06',
  endDate: '2026-07-10',
  days: 5,
  status,
  note: null,
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
});

vi.mock('../../../shared/native-hr/use-native-resource', async (original) => ({
  ...(await original<object>()),
  useNativeCollection: (path: string) =>
    collection<object>(
      path.startsWith('/v1/absences?')
        ? [
            absence('c00000000000000000000721', 'APPROVED', 'SICK'),
            absence('c00000000000000000000722', 'CANCELLED', 'TRAINING'),
          ]
        : path === '/v1/employment/assignments'
          ? [
              {
                id: 'c00000000000000000000711',
                personId: data.personId,
                label: 'Bibliothek',
                sourceSystem: 'HR',
                employmentStartDate: null,
                employmentEndDate: null,
                openingBalanceHours: null,
                openingLeaveYear: null,
                openingLeaveDays: null,
                terms: [],
              },
            ]
          : [],
    ),
}));

const page = (role: 'TEAM_LEAD' | 'HR', personId = OTHER) => {
  data.personId = personId;
  return renderScreen(createElement(EmploymentPage), { role });
};

describe("HR and another person's absences", () => {
  it('lists them, takes an entry and takes days out of approved ones', () => {
    const markup = page('HR');
    expect(markup).toContain('Abwesenheiten</h2>');
    expect(markup).toContain('Krank');
    expect(markup).toContain('6.7.2026');
    expect(markup).toContain('Abwesenheit eintragen');
    expect(markup.match(/aria-label="Tage herausnehmen: /g)).toHaveLength(1);
    expectReadable(markup);
  });

  it('shows the section to HR only, and never for oneself', () => {
    expect(page('TEAM_LEAD')).not.toContain('Abwesenheiten</h2>');
    expect(page('HR', OWN_ID)).not.toContain('Abwesenheiten</h2>');
  });
});
