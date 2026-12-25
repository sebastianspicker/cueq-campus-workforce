import { expect, it } from 'vitest';
import { TimeRuleEvaluationRequestSchema } from '@cueq/contracts';
import { outcomeSentence, ruleRequest } from './rule-request';

const block = { id: 0, date: '2026-03-13', start: '08:00', end: '16:30', holiday: false };

it('puts an end before the start on the next day, in Berlin time', () => {
  const request = ruleRequest(
    [
      { ...block, start: '22:00', end: '06:00' },
      { ...block, id: 1, date: '2026-03-12' },
    ],
    16,
    true,
  );
  expect(request.intervals[0]).toMatchObject({
    start: '2026-03-13T21:00:00.000Z',
    end: '2026-03-14T05:00:00.000Z',
  });
  expect(request.week).toBe('2026-03-12');
  expect(TimeRuleEvaluationRequestSchema.safeParse(request).success).toBe(true);
});

it('names every holiday once', () => {
  const request = ruleRequest(
    [
      { ...block, holiday: true },
      { ...block, id: 1, start: '17:00', end: '18:00', holiday: true },
    ],
    8,
    false,
  );
  expect(request.holidayDates).toEqual(['2026-03-13']);
});

it('refuses a time that the clock change skips', () => {
  expect(() => ruleRequest([{ ...block, date: '2026-03-29', start: '02:30' }], 8, false)).toThrow();
});

it('puts numbers and times into sentences and leaves unknown codes alone', () => {
  expect(
    outcomeSentence(
      {
        code: 'REST_HOURS_DEFICIT',
        message: '',
        context: { previousEnd: '2026-03-13T21:00:00.000Z', restHours: 9.5 },
      },
      'de',
    )?.values,
  ).toMatchObject({ restHours: '9,5', previousEnd: expect.stringContaining('22:00') });
  expect(outcomeSentence({ code: 'SOMETHING_NEW', message: 'x' }, 'de')).toBeNull();
});
