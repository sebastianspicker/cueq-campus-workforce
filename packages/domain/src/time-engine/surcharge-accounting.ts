/** Accounts for surcharge time by splitting work at midnights and at the edges of the windows. */
import type { SurchargeCategory, SurchargeRule } from '@cueq/policy';
import { toHolidaySet } from '../calendar/date-parsing.js';
import { toViolation } from '../rule-outcomes/violation.js';
import type { RuleViolation } from '../types.js';
import {
  forEachLocalStretch,
  isoDateOfDay,
  isWithinWindow,
  parseLocalTimeToMinute,
  weekdayOfDay,
  type OffsetLookup,
} from './local-time.js';
import type { TimeRuleEvaluationResult } from './types.js';
import type { WorkInterval } from './work-periods.js';

const MINUTE_MS = 60_000;

type SurchargeCategoryConfig = SurchargeRule['categories'][number];

/** Total surcharge minutes per category, highest priority first; only full minutes count. */
export function evaluateSurcharges(
  intervals: readonly WorkInterval[],
  options: { holidayDates?: string[]; shiftWork?: boolean; offsetAt: OffsetLookup },
  rule: SurchargeRule,
  violations: RuleViolation[],
): TimeRuleEvaluationResult['surchargeMinutes'] {
  const nightStart = parseLocalTimeToMinute(rule.nightWindow.startLocalTime);
  const nightEnd = parseLocalTimeToMinute(rule.nightWindow.endLocalTime);
  const saturdayStart = parseLocalTimeToMinute(rule.saturdayWindow.startLocalTime);
  const saturdayEnd = parseLocalTimeToMinute(rule.saturdayWindow.endLocalTime);
  const decemberStart = parseLocalTimeToMinute(rule.dec24And31StartLocalTime);
  if (
    nightStart === null ||
    nightEnd === null ||
    saturdayStart === null ||
    saturdayEnd === null ||
    decemberStart === null
  ) {
    violations.push(
      toViolation({
        code: 'INVALID_SURCHARGE_WINDOW',
        message: 'All times of the surcharge windows must be valid HH:MM times.',
        context: {
          nightWindow: rule.nightWindow,
          saturdayWindow: rule.saturdayWindow,
          dec24And31StartLocalTime: rule.dec24And31StartLocalTime,
        },
      }),
    );
    return [];
  }

  const holidays = toHolidaySet(options.holidayDates);
  const configured = new Map(rule.categories.map((entry) => [entry.category, entry]));
  const totals = new Map<SurchargeCategoryConfig, number>();
  const add = (categories: SurchargeCategory[], milliseconds: number) => {
    const highest = categories
      .flatMap((category) => configured.get(category) ?? [])
      .sort((left, right) => right.priority - left.priority)[0];
    if (highest) totals.set(highest, (totals.get(highest) ?? 0) + milliseconds);
  };
  const edges = [nightStart, nightEnd, saturdayStart, saturdayEnd, decemberStart].sort(
    (left, right) => left - right,
  );

  for (const interval of intervals) {
    forEachLocalStretch(
      interval,
      edges,
      options.offsetAt,
      ({ startMs, endMs, day, minuteOfDay }) => {
        const milliseconds = endMs - startMs;
        const date = isoDateOfDay(day);
        const weekday = weekdayOfDay(day);
        // Night work is paid on top; of all the others only the highest applies.
        if (isWithinWindow(minuteOfDay, nightStart, nightEnd)) add(['NIGHT'], milliseconds);
        const others: SurchargeCategory[] = [];
        if (holidays.has(date)) others.push('HOLIDAY');
        if (/-12-(24|31)$/u.test(date) && minuteOfDay >= decemberStart) others.push('DEC_24_31');
        if (weekday === 0) others.push('SUNDAY');
        if (
          weekday === 6 &&
          !options.shiftWork &&
          isWithinWindow(minuteOfDay, saturdayStart, saturdayEnd)
        ) {
          others.push('SATURDAY');
        }
        add(others, milliseconds);
      },
    );
  }

  return [...totals]
    .sort(([left], [right]) => right.priority - left.priority)
    .map(([{ category, ratePercent }, milliseconds]) => ({
      category,
      ratePercent,
      minutes: Math.floor(milliseconds / MINUTE_MS),
    }))
    .filter((line) => line.minutes > 0);
}
