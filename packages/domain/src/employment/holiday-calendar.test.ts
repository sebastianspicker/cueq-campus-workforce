import { describe, expect, it } from 'vitest';
import {
  easterSunday,
  HolidayCalendarIncompleteError,
  holidaysBetween,
  isKnownHoliday,
} from './holiday-calendar.js';

const stored2026 = [
  '2026-01-01',
  '2026-04-03',
  '2026-04-06',
  '2026-05-01',
  '2026-05-14',
  '2026-05-25',
  '2026-06-04',
  '2026-10-03',
  '2026-11-01',
  '2026-12-25',
  '2026-12-26',
];

describe('holiday calendar', () => {
  it.each([
    [2024, '2024-03-31'],
    [2025, '2025-04-20'],
    [2026, '2026-04-05'],
    [2027, '2027-03-28'],
    [2038, '2038-04-25'],
  ])('finds Easter %i', (year, date) => {
    expect(easterSunday(year).toISOString().slice(0, 10)).toBe(date);
  });

  it('computes the same dates for 2026 that were entered by hand', () => {
    expect(
      holidaysBetween({ holidayDates: [], region: 'DE-NW' }, '2026-01-01', '2026-12-31'),
    ).toEqual(stored2026);
  });

  it('continues a calendar that ends, across New Year', () => {
    const calendar = { holidayDates: stored2026, region: 'DE-NW' };
    expect(holidaysBetween(calendar, '2026-12-24', '2027-03-29')).toEqual([
      '2026-12-25',
      '2026-12-26',
      '2027-01-01',
      '2027-03-26',
      '2027-03-29',
    ]);
  });

  it('refuses a year that nobody entered, but keeps showing the week', () => {
    const calendar = { holidayDates: stored2026, region: null };
    expect(() => holidaysBetween(calendar, '2026-12-24', '2027-01-04')).toThrow(
      HolidayCalendarIncompleteError,
    );
    expect(isKnownHoliday(calendar, '2027-01-01')).toBe(false);
    expect(isKnownHoliday(calendar, '2026-12-25')).toBe(true);
  });

  it('accepts a calendar that was deliberately left empty', () => {
    expect(holidaysBetween({ holidayDates: [] }, '2027-01-01', '2027-12-31')).toEqual([]);
  });
});
