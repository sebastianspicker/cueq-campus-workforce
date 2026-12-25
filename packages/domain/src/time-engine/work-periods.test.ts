import { getWorkingTimeRules } from '@cueq/policy';
import { describe, expect, it } from 'vitest';
import { evaluateOnCallRestCompliance, evaluateTimeRules } from './index.js';

const { surchargeRule: _surchargeRule, ...rules } = getWorkingTimeRules('2026-03-01');

type Booking = [start: string, end: string, type?: 'WORK' | 'PAUSE' | 'DEPLOYMENT'];

/** Berlin winter time, so 08:00 is 07:00 UTC. */
const at = (local: string) => new Date(`${local}+01:00`).toISOString();

function evaluate(bookings: Booking[]) {
  return evaluateTimeRules(
    {
      week: '2026-W10',
      targetHours: 0,
      timezone: 'Europe/Berlin',
      intervals: bookings.map(([start, end, type = 'WORK']) => ({
        start: at(start),
        end: at(end),
        type,
      })),
    },
    rules,
  );
}
const codes = (bookings: Booking[]) => evaluate(bookings).violations.map(({ code }) => code);

describe('rules per work period', () => {
  it.each<[string, Booking[], string[]]>([
    [
      '18:00-06:00 without a break',
      [['2026-03-02T18:00:00', '2026-03-03T06:00:00']],
      ['MAX_DAILY_HOURS_EXCEEDED', 'BREAK_DEFICIT'],
    ],
    [
      '20:00-06:00 without a break',
      [['2026-03-02T20:00:00', '2026-03-03T06:00:00']],
      ['BREAK_DEFICIT'],
    ],
    [
      'a legal night shift with a break after midnight',
      [
        ['2026-03-02T22:00:00', '2026-03-03T00:30:00'],
        ['2026-03-03T01:00:00', '2026-03-03T06:30:00'],
      ],
      [],
    ],
    [
      'two legal night shifts that share a date',
      [
        ['2026-03-02T22:00:00', '2026-03-03T02:00:00'],
        ['2026-03-03T02:30:00', '2026-03-03T06:00:00'],
        ['2026-03-03T19:00:00', '2026-03-03T23:00:00'],
        ['2026-03-03T23:30:00', '2026-03-04T04:00:00'],
      ],
      [],
    ],
    [
      'two shifts on one date with 8 h rest',
      [
        ['2026-03-02T00:30:00', '2026-03-02T06:00:00'],
        ['2026-03-02T14:00:00', '2026-03-02T20:00:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a lunch break taken by clocking out',
      [
        ['2026-03-02T08:00:00', '2026-03-02T12:00:00'],
        ['2026-03-02T12:30:00', '2026-03-02T16:30:00'],
      ],
      [],
    ],
    [
      'the same break booked as PAUSE',
      [
        ['2026-03-02T08:00:00', '2026-03-02T12:00:00'],
        ['2026-03-02T12:00:00', '2026-03-02T12:30:00', 'PAUSE'],
        ['2026-03-02T12:30:00', '2026-03-02T16:30:00'],
      ],
      [],
    ],
    [
      'a split day',
      [
        ['2026-03-02T07:00:00', '2026-03-02T11:00:00'],
        ['2026-03-02T17:00:00', '2026-03-02T20:00:00'],
      ],
      [],
    ],
    [
      'a late shift followed by an early shift',
      [
        ['2026-03-02T14:00:00', '2026-03-02T18:00:00'],
        ['2026-03-02T18:30:00', '2026-03-02T22:00:00'],
        ['2026-03-03T06:00:00', '2026-03-03T12:00:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'an on-call deployment followed by a full rest',
      [
        ['2026-03-02T10:00:00', '2026-03-02T15:00:00'],
        ['2026-03-02T23:00:00', '2026-03-03T00:30:00', 'DEPLOYMENT'],
        ['2026-03-03T11:30:00', '2026-03-03T17:00:00'],
      ],
      [],
    ],
    [
      'an on-call deployment followed by a short rest',
      [
        ['2026-03-02T10:00:00', '2026-03-02T15:00:00'],
        ['2026-03-02T23:00:00', '2026-03-03T00:30:00', 'DEPLOYMENT'],
        ['2026-03-03T08:00:00', '2026-03-03T13:00:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a call-out at night and a short rest before a day with a lunch break',
      [
        ['2026-03-02T08:00:00', '2026-03-02T13:30:00'],
        ['2026-03-02T14:00:00', '2026-03-02T16:30:00'],
        ['2026-03-02T23:00:00', '2026-03-02T23:30:00', 'DEPLOYMENT'],
        ['2026-03-03T07:00:00', '2026-03-03T11:00:00'],
        ['2026-03-03T11:30:00', '2026-03-03T15:30:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a short night before a day with a lunch break',
      [
        ['2026-03-02T21:00:00', '2026-03-02T22:00:00'],
        ['2026-03-03T06:00:00', '2026-03-03T10:00:00'],
        ['2026-03-03T10:30:00', '2026-03-03T14:30:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a night that was too short is no break of the next day',
      [
        ['2026-03-02T08:00:00', '2026-03-02T13:00:00'],
        ['2026-03-02T23:00:00', '2026-03-02T23:30:00', 'DEPLOYMENT'],
        ['2026-03-03T07:00:00', '2026-03-03T12:00:00'],
        ['2026-03-03T12:15:00', '2026-03-03T16:30:00'],
      ],
      ['REST_HOURS_DEFICIT', 'BREAK_DEFICIT'],
    ],
    [
      'a call-out shortly before the shift, after a night that was too short',
      [
        ['2026-03-02T17:00:00', '2026-03-02T22:00:00'],
        ['2026-03-03T05:00:00', '2026-03-03T06:00:00', 'DEPLOYMENT'],
        ['2026-03-03T08:00:00', '2026-03-03T12:00:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a shift that begins right after a call-out',
      [
        ['2026-03-02T17:00:00', '2026-03-02T22:00:00'],
        ['2026-03-03T05:00:00', '2026-03-03T07:00:00', 'DEPLOYMENT'],
        ['2026-03-03T07:00:00', '2026-03-03T10:00:00'],
      ],
      ['REST_HOURS_DEFICIT'],
    ],
    [
      'a call-out after a full rest',
      [
        ['2026-03-02T07:00:00', '2026-03-02T12:00:00'],
        ['2026-03-02T23:15:00', '2026-03-03T00:15:00', 'DEPLOYMENT'],
        ['2026-03-03T08:00:00', '2026-03-03T13:00:00'],
      ],
      [],
    ],
  ])('%s', (_name, bookings, expected) => {
    expect(codes(bookings)).toEqual(expected);
  });

  it('does not chain short interruptions into a period longer than 24 hours', () => {
    const bookings = Array.from({ length: 9 }, (_, index): Booking => {
      const start = Date.parse(at('2026-03-02T08:00:00')) + index * 4 * 3_600_000;
      const local = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 19);
      return [local(start), local(start + 3_600_000)];
    });
    expect(codes(bookings)).toEqual(['REST_HOURS_DEFICIT']);
  });

  it('dates a period by the Berlin day it started on', () => {
    const [violation] = evaluate([['2026-03-02T18:00:00', '2026-03-03T06:00:00']]).violations;
    expect(violation?.context).toMatchObject({ day: '2026-03-02', workedHours: 12 });
  });
});

describe('quality of breaks', () => {
  it('does not count interruptions under 15 minutes', () => {
    const bookings = Array.from({ length: 7 }, (_, index): Booking => {
      const minutes = (value: number) =>
        `2026-03-02T${String(8 + Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}:00`;
      return [minutes(index * 75), minutes(index * 75 + 70)];
    });
    expect(codes(bookings)).toEqual(['BREAK_DEFICIT']);
  });

  it('reports one deficit for 8 h without a pause and short pauses afterwards', () => {
    const pauses = Array.from({ length: 6 }, (_, index): Booking => {
      const start = String(index * 5).padStart(2, '0');
      const end = String(index * 5 + 5).padStart(2, '0');
      return [`2026-03-02T16:${start}:00`, `2026-03-02T16:${end}:00`, 'PAUSE'];
    });
    expect(codes([['2026-03-02T08:00:00', '2026-03-02T16:00:00'], ...pauses])).toEqual([
      'BREAK_DEFICIT',
    ]);
  });

  it('reports more than 6 h in a row even when the breaks add up', () => {
    const { violations } = evaluate([
      ['2026-03-02T08:00:00', '2026-03-02T14:30:00'],
      ['2026-03-02T15:15:00', '2026-03-02T17:00:00'],
    ]);
    expect(violations).toEqual([
      expect.objectContaining({
        code: 'BREAK_DEFICIT',
        message: 'Worked 6.5 hours, more than 6 hours, without a break of at least 15 minutes.',
      }),
    ]);
  });
});

describe('seconds', () => {
  it('does not turn 20 seconds over the daily maximum into a violation', () => {
    const start = Date.parse(at('2026-03-02T06:00:00'));
    // 20 bookings of 30 min 1 s, a one-second gap between them and one real break.
    const intervals = Array.from({ length: 20 }, (_, index) => {
      const from = start + index * 1_802_000 + (index >= 10 ? 2_700_000 : 0);
      return {
        start: new Date(from).toISOString(),
        end: new Date(from + 1_801_000).toISOString(),
        type: 'WORK' as const,
      };
    });
    const result = evaluateTimeRules({ week: '2026-W10', targetHours: 0, intervals }, rules);
    expect(result.violations).toEqual([]);
    expect(result.actualHours).toBe(10.01);
  });

  it('counts 10 min 5 s as such, wherever the minute starts', () => {
    expect(evaluate([['2026-03-02T08:00:45', '2026-03-02T08:10:50']]).actualHours).toBe(0.17);
  });

  it('rejects a rest that is 15 seconds short and does not show it as 11 h', () => {
    const { violations } = evaluate([
      ['2026-03-02T15:00:00', '2026-03-02T20:00:15'],
      ['2026-03-03T07:00:00', '2026-03-03T12:00:00'],
    ]);
    expect(violations).toEqual([
      expect.objectContaining({
        code: 'REST_HOURS_DEFICIT',
        message: 'Rest period 10.99h is below required 11h.',
      }),
    ]);
  });
});

describe('weekly hours', () => {
  /** Monday to Friday from the given Monday, `hours` a day with a 45 min break after 5 h. */
  const week = (monday: string, hours: number, days = 5): Booking[] =>
    Array.from({ length: days }, (_, index) => {
      const day = new Date(Date.parse(`${monday}T00:00:00Z`) + index * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const end = 7 * 60 + 45 + hours * 60;
      const clock = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
      return [
        [`${day}T07:00:00`, `${day}T12:00:00`],
        [`${day}T12:45:00`, `${day}T${clock}:00`],
      ] as Booking[];
    }).flat();
  const result = (bookings: Booking[]) => {
    const { violations, warnings } = evaluate(bookings);
    return {
      violations: violations.map(({ code }) => code),
      weekly: warnings.filter(({ code }) => code === 'MAX_WEEKLY_HOURS_EXTENDED_RANGE').length,
    };
  };

  it('warns about five days of 10 h but accepts them', () => {
    expect(result(week('2026-03-02', 10))).toEqual({ violations: [], weekly: 1 });
  });

  it('judges each week of a normal month on its own', () => {
    const month = ['2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23'];
    expect(result(month.flatMap((monday) => week(monday, 8)))).toEqual({
      violations: [],
      weekly: 0,
    });
  });

  it('accepts 60 h and rejects 70 h in one week', () => {
    expect(result(week('2026-03-02', 10, 6)).violations).toEqual([]);
    expect(result(week('2026-03-02', 10, 7)).violations).toEqual(['MAX_WEEKLY_HOURS_EXCEEDED']);
  });

  it('splits a Sunday night shift at Berlin midnight', () => {
    // 10 h Monday to Saturday, then 22:00-02:00 on Sunday: 62 h, plus 2 h in the next week.
    const { violations } = evaluate([
      ...week('2026-03-02', 10, 6),
      ['2026-03-08T22:00:00', '2026-03-09T02:00:00'],
    ]);
    expect(violations).toEqual([
      expect.objectContaining({
        code: 'MAX_WEEKLY_HOURS_EXCEEDED',
        context: { week: 'from 2026-03-02', workedHours: 62 },
      }),
    ]);
  });
});

it.each<[string, string, Booking[], string]>([
  [
    'one call-out, short rest',
    '2026-03-02T15:00:00',
    [['2026-03-02T23:00:00', '2026-03-03T00:30:00']],
    '2026-03-03T08:00:00',
  ],
  [
    'full rest before the call-out',
    '2026-03-02T12:00:00',
    [['2026-03-02T23:15:00', '2026-03-03T00:15:00']],
    '2026-03-03T08:00:00',
  ],
  [
    'two call-outs, never a full rest',
    '2026-03-02T14:00:00',
    [
      ['2026-03-02T20:00:00', '2026-03-02T21:00:00'],
      ['2026-03-03T02:00:00', '2026-03-03T03:00:00'],
    ],
    '2026-03-03T08:00:00',
  ],
  [
    'full rest between two call-outs',
    '2026-03-02T14:00:00',
    [
      ['2026-03-02T17:00:00', '2026-03-02T18:00:00'],
      ['2026-03-03T05:30:00', '2026-03-03T06:00:00'],
    ],
    '2026-03-03T10:30:00',
  ],
  [
    'full rest after the call-out',
    '2026-03-02T15:00:00',
    [['2026-03-02T19:00:00', '2026-03-02T20:00:00']],
    '2026-03-03T07:00:00',
  ],
])('judges a rest like the on-call check: %s', (_name, previousEnd, calls, nextStart) => {
  const hour = (local: string, hours: number) =>
    new Date(Date.parse(`${local}Z`) + hours * 3_600_000).toISOString().slice(0, 19);
  const duty = evaluateOnCallRestCompliance(
    {
      work: [{ start: at(hour(previousEnd, -5)), end: at(previousEnd) }],
      deployments: calls.map(([start, end]) => ({ start: at(start), end: at(end) })),
      nextShiftStart: at(nextStart),
    },
    rules,
  );
  const found = codes([
    [hour(previousEnd, -5), previousEnd],
    ...calls.map(([start, end]): Booking => [start, end, 'DEPLOYMENT']),
    [nextStart, hour(nextStart, 5)],
  ]);
  expect(found.includes('REST_HOURS_DEFICIT')).toBe(!duty.compliant);
});

it('does not count a rest that was too short as the break of the next shift', () => {
  // Only 15 minutes of break in the shift itself; the call-out ends 4 h or 3 h before it.
  const shift: Booking[] = [
    ['2026-03-03T08:00:00', '2026-03-03T12:00:00'],
    ['2026-03-03T12:15:00', '2026-03-03T16:30:00'],
  ];
  const late: Booking = ['2026-03-02T14:00:00', '2026-03-02T22:00:00'];
  for (const call of ['03', '04']) {
    const start = `2026-03-03T${call}:00:00`;
    const end = `2026-03-03T0${Number(call) + 1}:00:00`;
    const found = codes([late, [start, end, 'DEPLOYMENT'], ...shift]);
    expect(found).toContain('REST_HOURS_DEFICIT');
    expect(found).toContain('BREAK_DEFICIT');
  }
});
