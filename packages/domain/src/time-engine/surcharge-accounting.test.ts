import { DEFAULT_SURCHARGE_RULE, getWorkingTimeRules } from '@cueq/policy';
import { describe, expect, it } from 'vitest';
import { evaluateTimeRules } from './index.js';
import { forEachLocalStretch, offsetLookup } from './local-time.js';

const rules = getWorkingTimeRules('2026-01-01');

function surcharges(
  start: string,
  end: string,
  options: { holidayDates?: string[]; shiftWork?: boolean; timezone?: string } = {},
  surchargeRule = rules.surchargeRule,
) {
  const { surchargeMinutes } = evaluateTimeRules(
    {
      week: '2026-W01',
      targetHours: 0,
      timezone: 'Europe/Berlin',
      intervals: [{ start, end, type: 'WORK' }],
      ...options,
    },
    { ...rules, surchargeRule },
  );
  return surchargeMinutes.map((line) => [line.category, line.minutes, line.ratePercent]);
}

describe('surcharges by TV-L paragraph 8', () => {
  it('starts night work at 21:00', () => {
    expect(surcharges('2026-03-02T20:00:00+01:00', '2026-03-02T21:00:00+01:00')).toEqual([]);
    expect(surcharges('2026-03-02T20:00:00+01:00', '2026-03-02T22:30:00+01:00')).toEqual([
      ['NIGHT', 90, 20],
    ]);
  });

  it('pays Saturdays from 13:00 to 21:00 and not for shift work', () => {
    const saturday = ['2026-03-07T08:00:00+01:00', '2026-03-07T14:00:00+01:00'] as const;
    expect(surcharges('2026-03-07T08:00:00+01:00', '2026-03-07T12:00:00+01:00')).toEqual([]);
    expect(surcharges(...saturday)).toEqual([['SATURDAY', 60, 20]]);
    expect(surcharges(...saturday, { shiftWork: true })).toEqual([]);
  });

  it('adds night work to Sunday work', () => {
    expect(surcharges('2026-03-08T21:00:00+01:00', '2026-03-08T22:00:00+01:00')).toEqual([
      ['SUNDAY', 60, 25],
      ['NIGHT', 60, 20],
    ]);
  });

  it('pays 24 December from 06:00 and holidays, only the highest of both and Sunday', () => {
    expect(surcharges('2026-12-24T05:00:00+01:00', '2026-12-24T12:00:00+01:00')).toEqual([
      ['DEC_24_31', 360, 35],
      ['NIGHT', 60, 20],
    ]);
    expect(
      surcharges('2026-04-05T10:00:00+02:00', '2026-04-05T12:00:00+02:00', {
        holidayDates: ['2026-04-05'],
      }),
    ).toEqual([['HOLIDAY', 120, 35]]);
  });

  it('skips surcharges when no rule is given', () => {
    const { surchargeMinutes } = evaluateTimeRules(
      {
        week: '2026-W10',
        targetHours: 0,
        intervals: [
          { start: '2026-03-08T10:00:00.000Z', end: '2026-03-08T12:00:00.000Z', type: 'WORK' },
        ],
      },
      { ...rules, surchargeRule: undefined },
    );
    expect(surchargeMinutes).toEqual([]);
  });
});

describe('Europe/Berlin clock changes', () => {
  const window = (startLocalTime: string, endLocalTime: string) => ({
    ...DEFAULT_SURCHARGE_RULE,
    nightWindow: { startLocalTime, endLocalTime },
    categories: DEFAULT_SURCHARGE_RULE.categories.filter(({ category }) => category === 'NIGHT'),
  });

  it('skips the missing local hour on 2026-03-29', () => {
    expect(
      surcharges(
        '2026-03-28T22:00:00.000Z',
        '2026-03-29T04:00:00.000Z',
        {},
        window('02:00', '03:00'),
      ),
    ).toEqual([]);
  });

  it('counts the repeated local hour twice on 2026-10-25', () => {
    expect(
      surcharges(
        '2026-10-24T22:00:00.000Z',
        '2026-10-25T04:00:00.000Z',
        {},
        window('02:00', '03:00'),
      ),
    ).toEqual([['NIGHT', 120, 20]]);
  });
});

it.each(['Europe/Berlin', 'Australia/Adelaide', 'Africa/Cairo', 'Asia/Kathmandu'])(
  'splits like a walk over every minute in %s',
  (timezone) => {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      dateStyle: 'short',
      timeStyle: 'short',
      hourCycle: 'h23',
    });
    const edges = [0, 90, 360, 1260];
    const segment = (minute: number) => edges.filter((edge) => edge <= minute).length;
    // Spring and autumn clock changes of all four zones lie in these windows.
    for (const [from, days] of [
      ['2026-03-27T10:07:00Z', 5],
      ['2026-04-03T10:07:00Z', 3],
      ['2026-04-23T10:07:00Z', 3],
      ['2026-10-02T10:07:00Z', 3],
      ['2026-10-23T10:07:00Z', 8],
    ] as const) {
      const startMs = Date.parse(from);
      const endMs = startMs + days * 86_400_000;
      const expected = new Map<string, number>();
      for (let ms = startMs; ms < endMs; ms += 60_000) {
        const [date = '', time = ''] = formatter.format(ms).split(', ');
        const [hour = 0, minute = 0] = time.split(':').map(Number);
        const key = `${date} ${segment(hour * 60 + minute)}`;
        expected.set(key, (expected.get(key) ?? 0) + 1);
      }
      const actual = new Map<string, number>();
      forEachLocalStretch({ startMs, endMs }, edges, offsetLookup(timezone), (stretch) => {
        const date = new Date(stretch.day * 86_400_000).toISOString().slice(0, 10);
        const key = `${date} ${segment(stretch.minuteOfDay)}`;
        actual.set(key, (actual.get(key) ?? 0) + (stretch.endMs - stretch.startMs) / 60_000);
      });
      expect(Object.fromEntries(actual)).toEqual(Object.fromEntries(expected));
    }
  },
);
