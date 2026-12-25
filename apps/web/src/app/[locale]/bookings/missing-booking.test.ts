import { expect, it } from 'vitest';
import { missingBookingRange } from './missing-booking';

const now = Date.parse('2026-04-10T12:00:00.000Z');

it('turns Berlin times into instants, in winter and in summer', () => {
  expect(missingBookingRange({ day: '2026-03-05', start: '08:00', end: '16:30' }, now)).toEqual({
    startTime: '2026-03-05T07:00:00.000Z',
    endTime: '2026-03-05T15:30:00.000Z',
  });
  expect(missingBookingRange({ day: '2026-04-09', start: '08:00', end: '09:00' }, now)).toEqual({
    startTime: '2026-04-09T06:00:00.000Z',
    endTime: '2026-04-09T07:00:00.000Z',
  });
});

it('ends a night shift on the next day', () => {
  expect(missingBookingRange({ day: '2026-03-05', start: '22:00', end: '06:00' }, now)).toEqual({
    startTime: '2026-03-05T21:00:00.000Z',
    endTime: '2026-03-06T05:00:00.000Z',
  });
});

it('refuses an hour that the clock change skips, and work that has not ended', () => {
  expect(missingBookingRange({ day: '2026-03-29', start: '02:30', end: '08:00' }, now)).toBeNull();
  expect(missingBookingRange({ day: '2026-04-10', start: '13:00', end: '18:00' }, now)).toBeNull();
});
