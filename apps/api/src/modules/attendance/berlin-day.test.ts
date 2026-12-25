import { describe, expect, it } from 'vitest';
import { addDays, berlinDate, berlinDayBounds, berlinMidnight, isoWeek } from './berlin-day.js';

describe('Berlin calendar-day boundaries', () => {
  it.each([
    ['2026-03-29T12:00:00Z', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z', 23],
    ['2026-10-25T12:00:00Z', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z', 25],
    ['2026-08-31T23:30:00Z', '2026-08-31T22:00:00.000Z', '2026-09-01T22:00:00.000Z', 24],
    ['2026-12-31T23:30:00Z', '2026-12-31T23:00:00.000Z', '2027-01-01T23:00:00.000Z', 24],
  ])('uses calendar midnights for %s', (instant, start, end, hours) => {
    const result = berlinDayBounds(new Date(instant));
    expect(result.dayStart.toISOString()).toBe(start);
    expect(result.dayEnd.toISOString()).toBe(end);
    expect((result.dayEnd.getTime() - result.dayStart.getTime()) / 3600000).toBe(hours);
  });
});

describe('Berlin calendar dates', () => {
  it('names the local date and its first instant', () => {
    expect(berlinDate(new Date('2026-03-31T22:30:00Z'))).toBe('2026-04-01');
    expect(berlinMidnight('2026-04-01').toISOString()).toBe('2026-03-31T22:00:00.000Z');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it.each([
    ['2026-01-01', '2025-12-29', 1],
    ['2026-12-31', '2026-12-28', 53],
    ['2027-01-03', '2026-12-28', 53],
    ['2027-01-04', '2027-01-04', 1],
  ])('finds the ISO week of %s', (date, monday, weekNumber) => {
    expect(isoWeek(date)).toEqual({ monday, weekNumber });
  });
});
