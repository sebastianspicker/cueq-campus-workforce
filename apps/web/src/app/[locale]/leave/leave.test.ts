import { expect, it } from 'vitest';
import { firstRemovableDay } from './absence-list';
import { balanceLines } from './leave-balance';

const absence = (status: 'REQUESTED' | 'APPROVED' | 'REJECTED', startDate: string) => ({
  status,
  startDate,
  endDate: '2026-07-10',
});

it('offers to take back only days the owner may still give up', () => {
  const today = '2026-07-06';
  expect(firstRemovableDay(absence('REQUESTED', '2026-07-01'), today)).toBe('2026-07-01');
  expect(firstRemovableDay(absence('APPROVED', '2026-07-08'), today)).toBe('2026-07-08');
  expect(firstRemovableDay(absence('APPROVED', '2026-07-06'), today)).toBe('2026-07-07');
  expect(firstRemovableDay(absence('APPROVED', '2026-07-01'), today)).toBe('2026-07-06');
  expect(firstRemovableDay(absence('APPROVED', '2026-07-01'), '2026-07-11')).toBeNull();
  expect(firstRemovableDay(absence('REJECTED', '2026-07-08'), today)).toBeNull();
});

it('shows lines that add up to the free days', () => {
  const balance = {
    personId: 'p',
    assignmentId: 'a',
    year: 2026,
    asOfDate: '2026-07-06',
    entitlement: 30,
    used: 12,
    planned: 5,
    requested: 3,
    remaining: 13,
    available: 5,
    carriedOver: -2,
    carriedOverUsed: 0,
    carriedOverRemaining: 0,
    carryOverDeadline: '2026-03-31',
    forfeited: 0,
    adjustments: -3,
    openingBalanceMissing: false,
  };
  const lines = balanceLines(balance);
  expect(lines.reduce((sum, [, days]) => sum + days, 0)).toBe(balance.available);
  expect(lines.map(([key]) => key)).toEqual([
    'entitlement',
    'overdrawn',
    'adjustments',
    'used',
    'planned',
    'requested',
  ]);
});
