/** Turns work periods and weekly totals into stable rule violations and warnings. */
import type { BreakRule, MaxHoursRule, RestRule } from '@cueq/policy';
import { roundToTwo } from '../numerical/precision.js';
import { toViolation } from '../rule-outcomes/violation.js';
import type { DomainWarning, RuleViolation } from '../types.js';
import { requiredBreakMinutes } from './break-rules.js';
import {
  forEachLocalStretch,
  isoDateOfDay,
  localDay,
  mondayOfDay,
  type OffsetLookup,
} from './local-time.js';
import type { ShortRest, WorkInterval, WorkPeriod } from './work-periods.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Hours in full minutes: some seconds more than the limit do not exceed it. */
function fullMinuteHours(milliseconds: number): number {
  return Math.floor(milliseconds / MINUTE_MS) / 60;
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}

/** Add one violation for every rest below the minimum. */
export function addRestViolations(
  shortRests: readonly ShortRest[],
  rule: RestRule,
  violations: RuleViolation[],
): void {
  for (const { previousEndMs, nextStartMs } of shortRests) {
    // Rounded down, so the message never shows a rest that looks long enough.
    const restHours = Math.floor(((nextStartMs - previousEndMs) / HOUR_MS) * 100) / 100;
    violations.push(
      toViolation({
        code: 'REST_HOURS_DEFICIT',
        message: `Rest period ${restHours}h is below required ${roundToTwo(rule.minRestHours)}h.`,
        ruleId: rule.id,
        ruleName: rule.name,
        context: { previousEnd: iso(previousEndMs), nextStart: iso(nextStartMs), restHours },
      }),
    );
  }
}

/** Add the daily maximum-hours warning or violation for one working day. */
export function addDailyMaxHoursOutcome(
  day: string,
  hours: number,
  maxRule: MaxHoursRule,
  warnings: DomainWarning[],
  violations: RuleViolation[],
  period?: WorkPeriod,
): void {
  const workedHours = roundToTwo(hours);
  if (hours > maxRule.maxDailyHoursExtended) {
    violations.push(
      toViolation({
        code: 'MAX_DAILY_HOURS_EXCEEDED',
        message: `Worked hours ${workedHours} exceed daily maximum ${roundToTwo(maxRule.maxDailyHoursExtended)}.`,
        ruleId: maxRule.id,
        ruleName: maxRule.name,
        context: {
          day,
          workedHours,
          ...(period && { from: iso(period.startMs), to: iso(period.endMs) }),
        },
      }),
    );
  } else if (hours > maxRule.maxDailyHours) {
    warnings.push({
      code: 'MAX_DAILY_HOURS_EXTENDED_RANGE',
      message:
        'Daily hours exceed the standard maximum and require compensatory tracking within the reference period.',
      context: { day, workedHours },
    });
  }
}

function addBreakViolation(
  day: string,
  period: WorkPeriod,
  rule: BreakRule,
  violations: RuleViolation[],
): void {
  const required = requiredBreakMinutes(fullMinuteHours(period.workMs), rule);
  const breakMinutes = Math.floor(period.breakMs / MINUTE_MS);
  const longestRunHours = fullMinuteHours(period.longestRunMs);
  const message =
    period.breakMs < required * MINUTE_MS
      ? `Required break is ${required} minutes, but only ${breakMinutes} minutes were recorded.`
      : longestRunHours > rule.maxRunHours
        ? `Worked ${roundToTwo(longestRunHours)} hours, more than ${rule.maxRunHours} hours, without a break of at least ${rule.minSegmentMinutes} minutes.`
        : null;
  if (!message) return;
  violations.push(
    toViolation({
      code: 'BREAK_DEFICIT',
      message,
      ruleId: rule.id,
      ruleName: rule.name,
      context: {
        day,
        from: iso(period.startMs),
        to: iso(period.endMs),
        requiredBreakMinutes: required,
        breakMinutes,
        longestRunHours: roundToTwo(longestRunHours),
      },
    }),
  );
}

/** Judge daily maximum and breaks per work period, dated by the local day it started on. */
export function addWorkPeriodOutcomes(
  periods: readonly WorkPeriod[],
  rules: { maxHoursRule: MaxHoursRule; breakRule: BreakRule },
  offsetAt: OffsetLookup,
  warnings: DomainWarning[],
  violations: RuleViolation[],
): void {
  for (const period of periods) {
    const day = isoDateOfDay(localDay(period.startMs, offsetAt));
    addDailyMaxHoursOutcome(
      day,
      fullMinuteHours(period.workMs),
      rules.maxHoursRule,
      warnings,
      violations,
      period,
    );
    addBreakViolation(day, period, rules.breakRule, violations);
  }
}

/** One week above the weekly average limit needs compensation; above the hard limit it is illegal. */
export function addWeeklyHoursOutcome(
  week: string,
  hours: number,
  rule: MaxHoursRule,
  warnings: DomainWarning[],
  violations: RuleViolation[],
): void {
  const workedHours = roundToTwo(hours);
  if (hours > rule.maxWeeklyHoursExtended) {
    violations.push(
      toViolation({
        code: 'MAX_WEEKLY_HOURS_EXCEEDED',
        message: `Worked hours ${workedHours} in the week ${week} exceed the maximum ${rule.maxWeeklyHoursExtended}.`,
        ruleId: rule.id,
        ruleName: rule.name,
        context: { week, workedHours },
      }),
    );
  } else if (hours > rule.maxWeeklyHours) {
    warnings.push({
      code: 'MAX_WEEKLY_HOURS_EXTENDED_RANGE',
      message: `Worked hours ${workedHours} in the week ${week} exceed ${rule.maxWeeklyHours} and must be balanced within ${rule.averagingWeeks} weeks.`,
      context: { week, workedHours },
    });
  }
}

/** Sum work per local ISO week and judge every week on its own. */
export function addWeeklyOutcomes(
  intervals: readonly WorkInterval[],
  rule: MaxHoursRule,
  offsetAt: OffsetLookup,
  warnings: DomainWarning[],
  violations: RuleViolation[],
): void {
  const weeks = new Map<number, number>();
  for (const interval of intervals) {
    forEachLocalStretch(interval, [], offsetAt, ({ startMs, endMs, day }) => {
      const monday = mondayOfDay(day);
      weeks.set(monday, (weeks.get(monday) ?? 0) + endMs - startMs);
    });
  }
  for (const [monday, milliseconds] of [...weeks].sort(([left], [right]) => left - right)) {
    const week = `from ${isoDateOfDay(monday)}`;
    addWeeklyHoursOutcome(week, fullMinuteHours(milliseconds), rule, warnings, violations);
  }
}
