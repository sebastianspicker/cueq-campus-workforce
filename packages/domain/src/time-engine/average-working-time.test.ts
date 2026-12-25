import { DEFAULT_MAX_HOURS_RULE } from '@cueq/policy';
import { expect, it } from 'vitest';
import { evaluateAverageWorkingTime } from './index.js';

const average = (hours: number, excusedDays = 0) =>
  evaluateAverageWorkingTime({ workedMinutes: hours * 60, excusedDays }, DEFAULT_MAX_HOURS_RULE);

it('accepts long weeks that are balanced within 24 weeks', () => {
  expect(average(12 * 56 + 12 * 40)).toBeNull();
});

it('warns when every week has 55 hours', () => {
  expect(average(24 * 55)).toMatchObject({
    code: 'AVERAGE_WEEKLY_HOURS_EXCEEDED',
    context: { averageHours: 55 },
  });
});

it('does not let leave and public holidays balance long weeks', () => {
  // 20 weeks of 55 h and four weeks of leave: 45.83 h over 24 weeks, 55 h over the weeks worked.
  expect(average(20 * 55)).toBeNull();
  expect(average(20 * 55, 24)).toMatchObject({ context: { averageHours: 55 } });
});

it('has no average when every day is excused', () => {
  expect(average(5, 144)).toBeNull();
});
