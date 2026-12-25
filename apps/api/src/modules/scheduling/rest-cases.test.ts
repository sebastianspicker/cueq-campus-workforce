/** One table for both answers: what the roster refuses, the on-call rest check reports. */
import { describe, expect, it } from 'vitest';
import { bookingRow, hr, person, world } from './__tests__/oncall-world.js';
import { availabilityProblem } from './roster-availability.helper.js';

type Span = [string, string];
const at = (clock: string) => new Date(`2099-03-${clock}:00Z`);
const span = ([start, end]: Span) => ({ startTime: at(start), endTime: at(end) });

const nextShift = (start: string) => ({
  startTime: at(start),
  endTime: new Date(at(start).getTime() + 4 * 3_600_000),
});

const cases: Array<{
  name: string;
  next: string;
  calls: Span[];
  shifts?: Span[];
  booked?: Span[];
  compliant: boolean;
}> = [
  {
    name: 'an earlier call-out that already broke the rest still counts',
    next: '03T08:00',
    shifts: [['02T06:00', '02T14:00']],
    calls: [
      ['02T20:00', '02T21:00'],
      ['03T02:00', '03T03:00'],
    ],
    compliant: false,
  },
  {
    name: 'a call-out that outlasts a planned shift counts',
    next: '03T06:00',
    shifts: [['02T08:00', '02T16:00']],
    calls: [['02T15:30', '02T23:00']],
    compliant: false,
  },
  {
    name: 'a shift running into the call-out leaves no rest before it',
    next: '03T06:00',
    shifts: [
      ['01T08:00', '01T16:00'],
      ['02T08:00', '02T16:00'],
    ],
    calls: [['02T15:30', '02T23:00']],
    compliant: false,
  },
  {
    name: 'a call-out inside a shift is no interruption',
    next: '03T06:00',
    shifts: [['02T08:00', '02T16:00']],
    calls: [['02T10:00', '02T11:00']],
    compliant: true,
  },
  {
    name: 'work booked beyond the planned end shortens the rest before the call-out',
    next: '03T08:00',
    shifts: [['02T06:00', '02T14:00']],
    booked: [['02T06:00', '02T20:00']],
    calls: [['03T02:00', '03T03:00']],
    compliant: false,
  },
  {
    name: 'booked work counts as previous work without any shift',
    next: '03T14:00',
    booked: [['02T08:00', '02T16:00']],
    calls: [['03T04:00', '03T05:00']],
    compliant: true,
  },
  {
    name: 'a call-out more than a day before the shift still interrupts the rest',
    next: '04T07:30',
    shifts: [['02T12:00', '02T20:00']],
    calls: [
      ['03T06:00', '03T07:00'],
      ['03T17:00', '03T21:00'],
    ],
    compliant: false,
  },
  {
    name: 'work booked until late shortens the rest without any call-out',
    next: '03T06:00',
    shifts: [['02T06:00', '02T14:00']],
    booked: [['02T06:00', '02T21:00']],
    calls: [],
    compliant: false,
  },
  {
    name: 'work booked after a call-out is work, and the rest starts again',
    next: '03T13:00',
    shifts: [['02T06:00', '02T14:00']],
    booked: [['03T03:30', '03T04:00']],
    calls: [['03T02:00', '03T03:00']],
    compliant: false,
  },
  {
    name: 'a call-out between the parts of a split shift interrupts no rest',
    next: '03T16:00',
    shifts: [['03T08:00', '03T12:00']],
    calls: [['03T13:00', '03T14:00']],
    compliant: true,
  },
  {
    name: 'work several days back shows that the person was rested',
    next: '09T14:00',
    shifts: [['05T08:00', '05T16:00']],
    calls: [['09T04:00', '09T05:00']],
    compliant: true,
  },
];

describe.each(cases)('$name', ({ next, calls, shifts = [], booked = [], compliant }) => {
  it('in the roster', () => {
    const problem = availabilityProblem(
      {
        id: 'next',
        shiftType: 'EARLY',
        ...nextShift(next),
      },
      {
        assignmentId: 'a',
        absences: [],
        others: shifts.map(span),
        deployments: calls.map(span),
        bookings: booked.map((entry) => ({ ...span(entry), isCallOut: false })),
        thresholds: { dailyMaxMinutes: 600, minRestMinutes: 660 },
      },
    );
    expect(problem?.code ?? null).toBe(compliant ? null : 'REST_PERIOD_VIOLATION');
  });

  it('in the on-call rest check', async () => {
    const f = world();
    f.db.onCallDeployment.findMany.mockResolvedValue(calls.map(span));
    f.db.booking.findMany.mockResolvedValue(
      booked.map(([start, end]) => bookingRow(at(start).toISOString(), at(end).toISOString())),
    );
    f.db.shiftAssignment.findMany.mockResolvedValue(
      [...shifts.map(span), nextShift(next)].map((shift) => ({ personId: person, shift })),
    );
    await expect(
      f.service.onCallCompliance(hr, person, at(next).toISOString()),
    ).resolves.toMatchObject({ compliant });
  });
});
