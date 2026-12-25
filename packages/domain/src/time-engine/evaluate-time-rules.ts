/** Orchestrates the pure time-rule engine and returns normalized violations, warnings, and totals. */
import { roundToTwo } from '../numerical/precision.js';
import { toViolation } from '../rule-outcomes/violation.js';
import type { DomainWarning, RuleViolation } from '../types.js';
import { classifyWorkIntervals } from './interval-classification.js';
import { offsetLookup } from './local-time.js';
import { addRestViolations, addWeeklyOutcomes, addWorkPeriodOutcomes } from './rule-outcomes.js';
import { evaluateSurcharges } from './surcharge-accounting.js';
import type {
  TimeEnginePolicy,
  TimeRuleEvaluationInput,
  TimeRuleEvaluationResult,
} from './types.js';
import { groupWorkPeriods, mergeWorkIntervals } from './work-periods.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

// The request contract holds the same budget; neither package may import the other.
const MAX_TIME_RULE_INTERVALS = 1_000;
const MAX_TIME_RULE_EVALUATION_MINUTES = 45 * 24 * 60;

function evaluationBudgetExceeded(input: TimeRuleEvaluationInput): boolean {
  if (input.intervals.length > MAX_TIME_RULE_INTERVALS) return true;
  let totalMinutes = 0;
  for (const interval of input.intervals) {
    const duration = Date.parse(interval.end) - Date.parse(interval.start);
    if (Number.isFinite(duration) && duration > 0) totalMinutes += duration / 60_000;
    if (totalMinutes > MAX_TIME_RULE_EVALUATION_MINUTES) return true;
  }
  return false;
}

function budgetExceededResult(input: TimeRuleEvaluationInput): TimeRuleEvaluationResult {
  return {
    actualHours: 0,
    deltaHours: roundToTwo(-input.targetHours),
    violations: [
      toViolation({
        code: 'TIME_EVALUATION_LIMIT_EXCEEDED',
        message: 'Time-rule evaluation exceeds the supported computation budget.',
        context: {
          intervalCount: input.intervals.length,
          maxIntervals: MAX_TIME_RULE_INTERVALS,
          maxMinutes: MAX_TIME_RULE_EVALUATION_MINUTES,
        },
      }),
    ],
    warnings: [],
    surchargeMinutes: [],
  };
}

/**
 * Evaluate ArbZG / TV-L time-tracking rules for the intervals of one person. PAUSE intervals are
 * optional: a break is the time between work intervals, booked or not.
 */
export function evaluateTimeRules(
  input: TimeRuleEvaluationInput,
  policy: TimeEnginePolicy,
): TimeRuleEvaluationResult {
  if (evaluationBudgetExceeded(input)) return budgetExceededResult(input);

  const { breakRule, maxHoursRule, restRule, surchargeRule } = policy;
  const offsetAt = offsetLookup(
    input.timezone ?? surchargeRule?.timezoneDefault ?? 'Europe/Berlin',
  );
  const warnings: DomainWarning[] = [];
  const violations: RuleViolation[] = [];
  const work = mergeWorkIntervals(classifyWorkIntervals(input.intervals, violations));
  const { periods, shortRests } = groupWorkPeriods(work, {
    minRestMs: restRule.minRestHours * HOUR_MS,
    minBreakMs: breakRule.minSegmentMinutes * MINUTE_MS,
  });

  addRestViolations(shortRests, restRule, violations);
  addWorkPeriodOutcomes(periods, { maxHoursRule, breakRule }, offsetAt, warnings, violations);
  addWeeklyOutcomes(work, maxHoursRule, offsetAt, warnings, violations);
  const surchargeMinutes = surchargeRule
    ? evaluateSurcharges(
        work,
        { holidayDates: input.holidayDates, shiftWork: input.shiftWork, offsetAt },
        surchargeRule,
        violations,
      )
    : [];

  const actualHours = roundToTwo(
    work.reduce((sum, interval) => sum + interval.endMs - interval.startMs, 0) / HOUR_MS,
  );
  return {
    actualHours,
    deltaHours: roundToTwo(actualHours - input.targetHours),
    violations,
    warnings,
    surchargeMinutes,
  };
}
