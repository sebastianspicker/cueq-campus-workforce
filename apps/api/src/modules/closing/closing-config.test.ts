import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closingBalanceAnomalyHours,
  closingBookingGapMinutes,
  closingCutoffDay,
  closingCutoffHour,
} from './closing-config.js';

afterEach(() => vi.unstubAllEnvs());

describe('closing configuration', () => {
  it('treats empty settings as unset', () => {
    for (const name of [
      'CLOSING_CUTOFF_DAY',
      'CLOSING_CUTOFF_HOUR',
      'CLOSING_BOOKING_GAP_MINUTES',
      'CLOSING_BALANCE_ANOMALY_HOURS',
    ]) {
      vi.stubEnv(name, ' ');
    }
    expect(closingCutoffDay()).toBe(3);
    expect(closingCutoffHour()).toBe(12);
    expect(closingBookingGapMinutes()).toBe(240);
    expect(closingBalanceAnomalyHours()).toBe(40);
  });

  it.each([
    ['CLOSING_CUTOFF_DAY', '0', closingCutoffDay],
    ['CLOSING_CUTOFF_DAY', '29', closingCutoffDay],
    ['CLOSING_CUTOFF_DAY', '3rd', closingCutoffDay],
    ['CLOSING_CUTOFF_HOUR', '24', closingCutoffHour],
    ['CLOSING_CUTOFF_HOUR', '12.5', closingCutoffHour],
    ['CLOSING_BOOKING_GAP_MINUTES', '20', closingBookingGapMinutes],
    ['CLOSING_BALANCE_ANOMALY_HOURS', 'x', closingBalanceAnomalyHours],
  ])('refuses %s=%s instead of correcting it silently', (name, value, read) => {
    vi.stubEnv(name, value);
    expect(read).toThrow(name);
  });
});
