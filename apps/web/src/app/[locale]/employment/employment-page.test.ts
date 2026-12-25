import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OWN_ID, renderScreen } from '../../../shared/native-hr/screen-test';
import { collection } from '../../../shared/testing/render-screen';
import EmploymentPage from './page';

const appointment = vi.hoisted(() => ({
  id: 'c00000000000000000000711',
  personId: 'c00000000000000000000712',
  label: 'Bibliothek',
  sourceSystem: 'HR',
  employmentStartDate: null,
  employmentEndDate: null,
  openingBalanceHours: null,
  openingLeaveYear: null,
  openingLeaveDays: null,
  terms: [],
}));

vi.mock('../../../shared/native-hr/use-native-resource', async (original) => ({
  ...(await original<object>()),
  useNativeCollection: (path: string) =>
    collection(path === '/v1/employment/assignments' ? [{ ...appointment }] : []),
}));

const page = (role: 'TEAM_LEAD' | 'HR') =>
  renderScreen(createElement(EmploymentPage), { role, capabilities: ['personnel.read'] });

describe("another person's appointment", () => {
  it('shows time accounts to HR only', () => {
    expect(page('HR')).toContain('Zeitkonten</h2>');
    expect(page('TEAM_LEAD')).not.toContain('Zeitkonten</h2>');
  });

  it('shows them for an own appointment', () => {
    appointment.personId = OWN_ID;
    expect(page('TEAM_LEAD')).toContain('Zeitkonten</h2>');
  });
});
