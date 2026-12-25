/** Checks the average weekly working time over the reference period. */
import type { MaxHoursRule } from '@cueq/policy';
import { roundToTwo } from '../numerical/precision.js';
import type { DomainWarning } from '../types.js';

/** The law counts Monday to Saturday as working days: 48 hours a week are 8 hours on each. */
const WORKING_DAYS_PER_WEEK = 6;

export interface AverageWorkingTimeInput {
  /** Working time in the whole reference period of `rule.averagingWeeks` weeks. */
  workedMinutes: number;
  /**
   * Days from Monday to Saturday in that period that cannot balance long weeks: public holidays
   * and leave or sickness, but not time off in lieu.
   */
  excusedDays: number;
}

/** Warns when the weekly average exceeds the limit; excused days leave the divisor. */
export function evaluateAverageWorkingTime(
  input: AverageWorkingTimeInput,
  rule: MaxHoursRule,
): DomainWarning | null {
  const days = rule.averagingWeeks * WORKING_DAYS_PER_WEEK - input.excusedDays;
  const minutesPerWeek =
    days > 0 ? (Math.floor(input.workedMinutes) / days) * WORKING_DAYS_PER_WEEK : 0;
  if (minutesPerWeek <= rule.maxWeeklyHours * 60) return null;

  const averageHours = roundToTwo(minutesPerWeek / 60);
  return {
    code: 'AVERAGE_WEEKLY_HOURS_EXCEEDED',
    message: `Average ${averageHours} hours a week over ${rule.averagingWeeks} weeks exceed ${rule.maxWeeklyHours}.`,
    context: { averageHours, excusedDays: input.excusedDays },
  };
}
