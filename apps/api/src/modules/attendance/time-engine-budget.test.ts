import { TimeRuleEvaluationRequestSchema } from '@cueq/contracts';
import { evaluateTimeRules } from '@cueq/domain';
import { getWorkingTimeRules } from '@cueq/policy';
import { describe, expect, it } from 'vitest';

// The budget is written down in both packages, because neither may import the other.
describe('the computation budget of a rule evaluation', () => {
  const minute = (index: number) => new Date(Date.UTC(2026, 2, 2, 0, index)).toISOString();
  const request = (count: number, minutesEach: number) => ({
    week: '2026-W10',
    targetHours: 0,
    intervals: Array.from({ length: count }, (_, index) => ({
      start: minute(index * minutesEach),
      end: minute((index + 1) * minutesEach),
      type: 'WORK' as const,
    })),
  });

  it.each([
    ['1000 intervals', request(1000, 1), true],
    ['1001 intervals', request(1001, 1), false],
    ['45 days', request(45, 24 * 60), true],
    ['more than 45 days', request(46, 24 * 60), false],
  ])('is the same for %s in the contract and the engine', (_name, input, accepted) => {
    const codes = evaluateTimeRules(input, getWorkingTimeRules('2026-03-02')).violations.map(
      ({ code }) => code,
    );
    expect(TimeRuleEvaluationRequestSchema.safeParse(input).success).toBe(accepted);
    expect(codes.includes('TIME_EVALUATION_LIMIT_EXCEEDED')).toBe(!accepted);
  });
});
