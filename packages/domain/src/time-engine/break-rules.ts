/** Resolve required break time from the policy thresholds. */
import type { BreakRule } from '@cueq/policy';

export function requiredBreakMinutes(workedHours: number, rule: BreakRule): number {
  return rule.thresholds
    .filter((threshold) => workedHours > threshold.workedHoursMin)
    .reduce((minutes, threshold) => Math.max(minutes, threshold.requiredBreakMinutes), 0);
}
