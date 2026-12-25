/** Public time-engine compatibility surface. */
export { evaluateTimeRules } from './evaluate-time-rules.js';
export type {
  TimeEnginePolicy,
  TimeRuleEvaluationInput,
  TimeRuleEvaluationResult,
  TimeRuleInterval,
} from './types.js';
export type { AverageWorkingTimeInput } from './average-working-time.js';
export { evaluateAverageWorkingTime } from './average-working-time.js';
export type { ShortRest, WorkInterval, WorkPeriod } from './work-periods.js';
export { groupWorkPeriods, mergeWorkIntervals } from './work-periods.js';
export type { OnCallRestInput, OnCallRestResult } from './oncall-rest.js';
export { evaluateOnCallRestCompliance } from './oncall-rest.js';
