import { expect, it } from 'vitest';
import { getVisibleNavAreas } from './nav-items';
import type { MeProfile } from './types';

const paths = (profile: Partial<MeProfile>) =>
  getVisibleNavAreas({ role: 'EMPLOYEE', capabilities: [], ...profile } as MeProfile).flatMap(
    (area) => area.items.map((item) => item.path),
  );

it('offers an employee only pages that answer', () => {
  expect(paths({})).toEqual([
    'dashboard',
    'bookings',
    'leave',
    'team-calendar',
    'roster',
    'oncall',
    'approvals',
  ]);
});

it('adds a page with the right it needs, whatever the role', () => {
  expect(paths({ capabilities: ['documents.read'] })).toContain('documents');
  expect(paths({ role: 'PAYROLL', capabilities: ['hr.reconcile'] })).toContain('hr-admin');
  expect(paths({ role: 'PAYROLL' })).toEqual([
    'dashboard',
    'bookings',
    'leave',
    'approvals',
    'closing',
  ]);
});

it('offers personnel records only to those who may read them', () => {
  expect(paths({ capabilities: ['personnel.read'] })).toContain('personnel');
  expect(paths({ capabilities: ['profile.request', 'profile.approve'] })).not.toContain(
    'personnel',
  );
});

it('offers integrations to HR and administrators only', () => {
  expect(paths({ role: 'HR' })).toContain('integrations');
  expect(paths({ role: 'ADMIN' })).toContain('integrations');
  expect(paths({})).not.toContain('integrations');
});

it('offers substitutes to those who may name one', () => {
  for (const role of ['TEAM_LEAD', 'SHIFT_PLANNER', 'HR', 'ADMIN'] as const) {
    expect(paths({ role })).toContain('substitutes');
  }
  expect(paths({})).not.toContain('substitutes');
});

it('offers time types to HR and administrators only', () => {
  expect(paths({ role: 'HR' })).toContain('time-types');
  expect(paths({ role: 'ADMIN' })).toContain('time-types');
  expect(paths({ role: 'TEAM_LEAD' })).not.toContain('time-types');
});

it('shows nothing that depends on the person before the profile is known', () => {
  const items = getVisibleNavAreas(null).flatMap((area) => area.items);
  expect(items.every((item) => !item.roles && !item.capabilities)).toBe(true);
});
