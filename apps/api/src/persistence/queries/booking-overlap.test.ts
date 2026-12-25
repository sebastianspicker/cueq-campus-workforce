import { expect, it } from 'vitest';
import { bookingOverlapWhere } from './booking-overlap.js';

const startTime = new Date('2026-03-03T07:00:00.000Z');

it.each([
  ['a running booking', null],
  ['a completed booking', new Date('2026-03-03T15:00:00.000Z')],
])('lets %s ignore an open booking that was forgotten the day before', (_name, endTime) => {
  expect(bookingOverlapWhere({ personId: 'person', startTime, endTime })).toEqual({
    personId: 'person',
    ...(endTime ? { startTime: { lt: endTime } } : {}),
    OR: [
      { endTime: null, startTime: { gt: new Date('2026-03-02T15:00:00.000Z') } },
      { endTime: { gt: startTime } },
    ],
  });
});
