import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { collection, expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import ProjectsPage from './page';
import { changedFields, emptyProject } from './project-fields';
import {
  canEndMembership,
  membershipDays,
  membershipInterval,
  monthInstants,
  parseDuration,
  totalMinutes,
} from './project-logic';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const session = vi.hoisted(() => ({ capabilities: [] as string[] }));
vi.mock('../../../components/AppWorkspace', () => ({
  useSessionContext: () => ({ assignmentId: id(9), profile: session }),
}));
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeCollection: (path: string) => {
    if (path.startsWith('/v1/projects/time/unallocated'))
      return collection([
        {
          id: id(1),
          bookingId: id(1),
          assignmentId: id(9),
          startTime: '2026-03-09T07:00:00.000Z',
          endTime: '2026-03-09T11:00:00.000Z',
          unallocatedMinutes: 210,
        },
      ]);
    if (path.startsWith('/v1/projects?'))
      return collection([
        {
          id: id(2),
          code: 'P-1',
          name: 'Alpha',
          organizationUnitName: 'Physik',
          managerName: 'Ada Byron',
          archivedAt: null,
        },
      ]);
    return collection([]);
  },
  useNativeMutation: () => ({ refused: new Set(), loading: false, error: null, message: null }),
}));

beforeEach(() => {
  session.capabilities = [];
});

it('shows names and hours, and only the forms the person may use', () => {
  const reader = renderScreen(createElement(ProjectsPage));
  expectReadable(reader);
  expect(reader).toContain('Ada Byron');
  expect(reader).not.toContain('Projekt anlegen');
  expect(reader).not.toContain('Meine Projektzeit');

  session.capabilities = ['projects.allocate', 'projects.manage'];
  const lead = renderScreen(createElement(ProjectsPage));
  expectReadable(lead);
  expect(lead).toContain('Projekt anlegen');
  expect(lead).toContain('value="3:30"');
  expect(lead).toContain('Zeit vom 9. März 2026, Beginn 08:00 Uhr, buchen');
});

it('reads hours as people write them', () => {
  expect(parseDuration('3:30')).toBe(210);
  expect(parseDuration(' 2 ')).toBe(120);
  for (const wrong of ['', '0', '3,5', '1:75', 'x']) expect(parseDuration(wrong)).toBeNull();
});

it('adds to what a booking already has on the same project', () => {
  const booked = [{ bookingId: 'b', projectId: 'p', minutes: 60 }];
  expect(totalMinutes(booked, 'b', 'p', 30)).toBe(90);
  expect(totalMinutes(booked, 'b', 'other', 30)).toBe(30);
});

it('asks for a Berlin month and counts the last day of a membership', () => {
  expect(monthInstants('2026-03')).toEqual({
    from: '2026-02-28T23:00:00.000Z',
    to: '2026-03-31T22:00:00.000Z',
  });
  const stored = membershipInterval('2026-03-01', '2026-03-31');
  expect(stored.effectiveTo).toBe('2026-04-01T00:00:00.000Z');
  expect(membershipDays(stored)).toEqual({ first: '2026-03-01', last: '2026-03-31' });
  expect(canEndMembership(stored, Date.parse('2026-03-10T00:00:00Z'))).toBe(true);
  expect(canEndMembership(stored, Date.parse('2026-02-01T00:00:00Z'))).toBe(false);
});

it('saves only the fields that were edited', () => {
  const loaded = { ...emptyProject, name: 'Alpha', managerId: id(1), budgetHours: '10' };
  expect(changedFields(loaded, loaded)).toEqual({});
  expect(changedFields(loaded, { ...loaded, name: 'Beta ', budgetHours: '' })).toEqual({
    name: 'Beta',
    budgetHours: null,
  });
});
