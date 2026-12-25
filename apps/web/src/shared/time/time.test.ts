import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  berlinInstant,
  berlinMonth,
  berlinToday,
  monthBounds,
} from './calendar-defaults';
import { isoInstantToLocalDateTimeInput, localDateTimeInputToIsoInstant } from './datetime-local';
import { formatDay, formatDayRange, formatHours, formatTime } from './format';

describe('Berlin wall-clock input', () => {
  it.each([
    ['2026-01-15T08:30', '2026-01-15T07:30:00.000Z'],
    ['2026-07-15T08:30', '2026-07-15T06:30:00.000Z'],
    ['2026-03-29T01:59', '2026-03-29T00:59:00.000Z'],
    ['2026-03-29T03:00', '2026-03-29T01:00:00.000Z'],
    // The hour that exists twice means its first occurrence.
    ['2026-10-25T02:30', '2026-10-25T00:30:00.000Z'],
    ['2026-10-25T03:00', '2026-10-25T02:00:00.000Z'],
  ])('reads %s', (input, instant) => {
    expect(localDateTimeInputToIsoInstant(input)).toBe(instant);
    expect(isoInstantToLocalDateTimeInput(instant)).toBe(input);
  });

  it.each(['2026-03-29T02:30', '2026-02-30T08:00', '2026-13-01T08:00', '2026-01-01T24:00', '8:00'])(
    'refuses %s',
    (input) => expect(localDateTimeInputToIsoInstant(input)).toBeNull(),
  );
});

describe('Berlin calendar defaults', () => {
  it('changes the day and the month at Berlin midnight', () => {
    expect(berlinToday(new Date('2026-12-31T22:59:00Z'))).toBe('2026-12-31');
    expect(berlinToday(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01');
    expect(berlinMonth(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01');
    expect(berlinMonth(new Date('2026-01-31T12:00:00Z'), 1)).toBe('2026-02');
  });

  it('knows month ends', () => {
    expect(monthBounds('2028-02')).toEqual({ first: '2028-02-01', last: '2028-02-29' });
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(berlinInstant('2026-06-01', '00:00')).toBe('2026-05-31T22:00:00.000Z');
  });
});

describe('dates and hours for people', () => {
  it('shows instants in Berlin time and leaves calendar days alone', () => {
    expect(formatDay('2026-03-31T22:30:00.000Z', 'de')).toBe('1. April 2026');
    expect(formatDay('2026-03-31T00:00:00.000Z', 'de')).toBe('31. März 2026');
    expect(formatTime('2026-03-31T22:30:00.000Z', 'de')).toBe('00:30');
    expect(formatDayRange('2026-04-01', '2026-04-01', 'en')).toBe('1 April 2026');
  });

  it.each([
    [7.9667, false, '7:58'],
    [-0.5, false, '−0:30'],
    [12.5667, true, '+12:34'],
    [0.001, true, '0:00'],
    [1.9999, false, '2:00'],
  ])('writes %d hours', (hours, signed, text) => expect(formatHours(hours, signed)).toBe(text));
});
