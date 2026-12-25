import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowDelegationRule } from '@cueq/contracts';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import SubstitutesPage from './page';
import {
  firstDay,
  kindsLeft,
  lastDayOf,
  offeredPeople,
  period,
  ruleKinds,
  substitutions,
  type Candidates,
} from './substitute-logic';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const rule = (n: number, part: Partial<WorkflowDelegationRule>): WorkflowDelegationRule => ({
  id: id(n),
  delegatorId: id(100),
  delegateId: id(101),
  workflowType: 'LEAVE_REQUEST',
  organizationUnitId: null,
  ...period('2030-03-09', '2030-03-13'),
  isActive: true,
  priority: 0,
  createdById: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  delegatorName: 'Ada Lead',
  delegateName: 'Ben Stand',
  ...part,
});

vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeResource: () => ({
    phase: 'ready',
    error: null,
    refreshing: false,
    load: async () => {},
    data: [rule(1, {}), rule(2, { workflowType: 'OVERTIME_APPROVAL' })],
  }),
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
  useNativeCollection: () => ({ phase: 'loading', data: null, refreshing: false, error: null }),
}));

describe('substitute page', () => {
  it('shows rules of the same person and days as one entry, in words', () => {
    const markup = renderScreen(createElement(SubstitutesPage), { role: 'TEAM_LEAD' });
    expectReadable(markup);
    expect(markup.match(/<tr>/g)).toHaveLength(2);
    expect(markup).toContain('Urlaubsanträge, Überstunden');
    expect(markup).toContain('9.–13. März 2030');
    expect(markup).toContain('geplant');
    expect(markup).not.toContain('Wählen Sie zuerst');
  });

  it('shows no form and no rules to an employee', () => {
    const markup = renderScreen(createElement(SubstitutesPage));
    expect(markup).not.toContain('<form');
    expect(markup).not.toContain('Ada Lead');
  });
});

describe('substitute rules', () => {
  it('covers whole Berlin days and shows the last one that counts', () => {
    const days = period('2026-10-24', '2026-10-25');
    expect(days).toEqual({
      activeFrom: '2026-10-23T22:00:00.000Z',
      activeTo: '2026-10-25T22:59:59.999Z',
    });
    expect([firstDay(days.activeFrom), lastDayOf(days.activeTo)]).toEqual([
      '2026-10-24',
      '2026-10-25',
    ]);
    expect(lastDayOf('2026-10-25T23:00:00.000Z')).toBe('2026-10-25');
  });

  it('tells running, planned and ended apart', () => {
    const at = (day: string) =>
      substitutions([rule(1, {})], new Date(`${day}T12:00:00Z`))[0]!.state;
    expect([at('2030-03-01'), at('2030-03-10'), at('2030-04-01')]).toEqual([
      'planned',
      'running',
      'ended',
    ]);
  });

  it('writes one rule per kind unless the substitute may decide everything', () => {
    const lead = { id: 'lead', name: 'Lea' };
    const hr = { id: 'hr', name: 'Hanna' };
    const candidates: Candidates = {
      ALL: [hr],
      LEAVE_REQUEST: [lead, hr],
      BOOKING_CORRECTION: [lead, hr],
      OVERTIME_APPROVAL: [lead, hr],
      SHIFT_SWAP: [hr],
      POST_CLOSE_CORRECTION: [hr],
    };
    expect(ruleKinds(candidates, 'hr', null)).toEqual([undefined]);
    expect(ruleKinds(candidates, 'lead', null)).toEqual([
      'LEAVE_REQUEST',
      'BOOKING_CORRECTION',
      'OVERTIME_APPROVAL',
    ]);
    expect(offeredPeople(candidates, null).map((one) => one.id)).toEqual(['hr', 'lead']);
    expect(offeredPeople(candidates, ['SHIFT_SWAP']).map((one) => one.id)).toEqual(['hr']);
  });
});

it('keeps only the unsaved kinds ticked after a failed save', () => {
  const planned = ['LEAVE_REQUEST', 'OVERTIME_APPROVAL', 'SHIFT_SWAP'] as const;
  expect(kindsLeft([...planned], 1, null)).toEqual(['OVERTIME_APPROVAL', 'SHIFT_SWAP']);
  expect(kindsLeft([...planned], 2, [...planned])).toEqual(['SHIFT_SWAP']);
  expect(kindsLeft([undefined], 0, null)).toBeNull();
});
