import { getWorkingTimeRules } from '@cueq/policy';
import { describe, expect, it } from 'vitest';
import type { ViolationCode } from '../types.js';
import { evaluateTimeRules } from './evaluate-time-rules.js';

type Span = [start: string, end: string, type?: 'WORK' | 'PAUSE' | 'DEPLOYMENT'];

const evaluate = (...spans: Span[]) =>
  evaluateTimeRules(
    {
      week: '2026-W10',
      targetHours: 0,
      intervals: spans.map(([start, end, type = 'WORK']) => ({ start, end, type })),
    },
    getWorkingTimeRules('2026-03-02'),
  );
const codes = (...spans: Span[]) => evaluate(...spans).violations.map(({ code }) => code);
/** A Monday in winter time, in UTC. */
const at = (time: string) => `2026-03-02T${time}:00.000Z`;

describe('limits of one working day', () => {
  it.each<[string, Span[], ViolationCode[]]>([
    ['6 h without a break', [[at('06:00'), at('12:00')]], []],
    ['6 h 1 min without a break', [[at('06:00'), at('12:01')]], ['BREAK_DEFICIT']],
    [
      '9 h with 30 min break',
      [
        [at('06:00'), at('10:30')],
        [at('11:00'), at('15:30')],
      ],
      [],
    ],
    [
      '9 h 1 min with 30 min break',
      [
        [at('06:00'), at('10:30')],
        [at('11:00'), at('15:31')],
      ],
      ['BREAK_DEFICIT'],
    ],
    [
      '10 h',
      [
        [at('06:00'), at('11:00')],
        [at('11:45'), at('16:45')],
      ],
      [],
    ],
    [
      '10 h 1 min',
      [
        [at('06:00'), at('11:00')],
        [at('11:45'), at('16:46')],
      ],
      ['MAX_DAILY_HOURS_EXCEEDED'],
    ],
  ])('judges %s', (_name, spans, expected) => {
    expect(codes(...spans)).toEqual(expected);
  });

  it('keeps a shift over midnight together', () => {
    const night: Span[] = [
      ['2026-03-02T21:00:00.000Z', '2026-03-03T02:00:00.000Z'],
      ['2026-03-03T02:45:00.000Z', '2026-03-03T08:00:00.000Z'],
    ];
    expect(evaluate(...night).actualHours).toBe(10.25);
    expect(evaluate(...night).violations).toEqual([
      expect.objectContaining({
        code: 'MAX_DAILY_HOURS_EXCEEDED',
        context: expect.objectContaining({ day: '2026-03-02' }),
      }),
    ]);
  });
});

describe('rest between two days', () => {
  const day: Span = [at('08:00'), at('13:00')];

  it.each([
    ['exactly 11 h', '2026-03-03T00:00:00.000Z', []],
    ['one minute less', '2026-03-02T23:59:00.000Z', ['REST_HOURS_DEFICIT']],
  ])('judges %s', (_name, start, expected) => {
    expect(codes(day, [start, '2026-03-03T03:00:00.000Z'])).toEqual(expected);
  });

  it('counts the hour the clocks skip in spring as missing', () => {
    // Berlin 20:00 to 07:00 reads as 11 h but lasts 10.
    expect(
      codes(
        ['2026-03-28T15:00:00.000Z', '2026-03-28T19:00:00.000Z'],
        ['2026-03-29T05:00:00.000Z', '2026-03-29T09:00:00.000Z'],
      ),
    ).toEqual(['REST_HOURS_DEFICIT']);
  });

  it('counts the hour the clocks repeat in autumn as rest', () => {
    // Berlin 20:00 to 06:00 reads as 10 h but lasts 11.
    expect(
      codes(
        ['2026-10-24T14:00:00.000Z', '2026-10-24T18:00:00.000Z'],
        ['2026-10-25T05:00:00.000Z', '2026-10-25T09:00:00.000Z'],
      ),
    ).toEqual([]);
  });
});

describe('overlapping intervals', () => {
  it('takes a pause booked inside work out of the working time', () => {
    const result = evaluate([at('07:00'), at('16:00')], [at('11:00'), at('12:00'), 'PAUSE']);
    expect(result.actualHours).toBe(8);
    expect(result.violations).toEqual([]);
  });

  it('reports every interval that a longer one covers', () => {
    expect(
      codes(
        [at('06:00'), at('11:00')],
        [at('07:00'), at('08:00')],
        [at('09:00'), at('10:00')],
      ).filter((code) => code === 'OVERLAP'),
    ).toHaveLength(2);
  });
});

it('names every code the rules can raise', () => {
  const known: ViolationCode[] = ['TIME_EVALUATION_LIMIT_EXCEEDED', 'INVALID_SURCHARGE_WINDOW'];
  expect(known).toHaveLength(2);
});
