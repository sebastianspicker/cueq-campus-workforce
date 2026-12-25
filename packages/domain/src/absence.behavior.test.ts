import { DEFAULT_LEAVE_RULE } from '@cueq/policy';
import { describe, expect, it } from 'vitest';
import {
  calculateLeaveLedger,
  parseDateOnly,
  parseDateOrDateTime,
  parseIsoDateTime,
  toHolidaySet,
} from './index.js';

describe('absence calculations through the public domain API', () => {
  it('allocates usage to carry-over before entitlement, applies cutoff, and ignores other years', () => {
    expect(
      calculateLeaveLedger({
        year: 2026,
        asOfDate: '2026-04-01',
        workTimeModelWeeklyHours: 39.83,
        priorYearCarryOverDays: 5,
        annualLeaveUsage: [
          { date: '2025-12-31', days: 9 },
          { date: '2026-03-15', days: 2 },
          { date: '2026-04-01', days: 2 },
          { date: '2026-04-02', days: 2 },
        ],
        adjustments: [
          { year: 2025, deltaDays: 10 },
          { year: 2026, deltaDays: 1 },
        ],
      }),
    ).toEqual({
      entitlementDays: 30,
      carriedOverDays: 5,
      forfeitedDays: 3,
      usedDays: 4,
      plannedDays: 2,
      carriedOverUsedDays: 2,
      carriedOverRemainingDays: 0,
      carryOverDeadline: '2026-03-31',
      currentYearUsedDays: 2,
      adjustmentsDays: 1,
      remainingDays: 29,
    });
  });
});

describe('calendar parsing contracts exported by the domain root', () => {
  it.each([
    ['2026-02-28', '2026-02-28T00:00:00.000Z'],
    ['2024-02-29', '2024-02-29T00:00:00.000Z'],
  ])('parses valid UTC dates: %s', (input, expected) => {
    expect(parseDateOnly(input).toISOString()).toBe(expected);
    expect(parseDateOrDateTime(input).toISOString()).toBe(expected);
  });

  it.each(['2026-02-29', '2026/02/28', 'not-a-date'])('rejects invalid dates: %s', (input) => {
    expect(() => parseDateOnly(input)).toThrow('Invalid date');
  });

  it('rejects non-string date values before format detection', () => {
    expect(() => parseDateOrDateTime(['2026-02-28'])).toThrow('expected a string');
  });

  it.each([
    ['2026-03-01T08:00:00.000Z', '2026-03-01T08:00:00.000Z'],
    ['2026-03-01T09:00:00+01:00', '2026-03-01T08:00:00.000Z'],
  ])('parses offset-aware instants: %s', (input, expected) => {
    expect(parseIsoDateTime(input).toISOString()).toBe(expected);
    expect(parseDateOrDateTime(input).toISOString()).toBe(expected);
  });

  it.each(['2026-03-01 08:00:00Z', '2026-03-01T25:00:00Z', '2026-02-30T08:00:00Z'])(
    'rejects malformed instants: %s',
    (input) => {
      expect(() => parseIsoDateTime(input)).toThrow();
    },
  );

  it('normalizes optional holiday input into an independent set', () => {
    expect(toHolidaySet()).toEqual(new Set());
    expect(toHolidaySet(['2026-01-01', '2026-01-01'])).toEqual(new Set(['2026-01-01']));
  });

  it('grants no carry-over when the rule disables it', () => {
    const ledger = calculateLeaveLedger(
      {
        year: 2026,
        asOfDate: '2026-02-01',
        workTimeModelWeeklyHours: 39.83,
        priorYearCarryOverDays: 10,
        annualLeaveUsage: [],
      },
      { ...DEFAULT_LEAVE_RULE, carryOver: { ...DEFAULT_LEAVE_RULE.carryOver, enabled: false } },
    );
    expect(ledger.carriedOverDays).toBe(0);
    expect(ledger.remainingDays).toBe(ledger.entitlementDays);
  });

  it('prorates entry and exit only when their own rule flag is set', () => {
    const entitlement = (proRataOnEntry: boolean, proRataOnExit: boolean) =>
      calculateLeaveLedger(
        {
          year: 2026,
          asOfDate: '2026-01-01',
          workTimeModelWeeklyHours: 39.83,
          employmentStartDate: '2026-04-01',
          employmentEndDate: '2026-06-30',
          annualLeaveUsage: [],
        },
        { ...DEFAULT_LEAVE_RULE, proRataOnEntry, proRataOnExit },
      ).entitlementDays;
    expect(entitlement(true, true)).toBe(8);
    expect(entitlement(true, false)).toBe(23);
    expect(entitlement(false, true)).toBe(15);
    expect(entitlement(false, false)).toBe(30);
  });
});

describe('entry and exit during a year', () => {
  const entitlement = (employmentStartDate: string, employmentEndDate?: string) =>
    calculateLeaveLedger({
      year: 2026,
      asOfDate: '2026-12-31',
      workTimeModelWeeklyHours: 39.83,
      employmentStartDate,
      employmentEndDate,
    }).entitlementDays;

  it.each([
    // Nine full months give 22.5 days; half a day is rounded up.
    { from: '2026-03-15', days: 23 },
    // Eleven full months give 27.5 days.
    { from: '2026-01-02', days: 28 },
    // Two full months give 5 days.
    { from: '2026-11-01', days: 5 },
    { from: '2026-01-31', to: '2026-02-01', days: 0 },
    // One full month gives 2.5 days.
    { from: '2026-01-31', to: '2026-02-28', days: 3 },
    { from: '2026-01-01', to: '2026-04-29', days: 8 },
  ])('grants a twelfth per full month from $from', ({ from, to, days }) => {
    expect(entitlement(from, to)).toBe(days);
  });
});
