/** Turns the blocks somebody typed in into a rule test, and its outcomes into sentences. */
import type { TimeRuleEvaluationRequest } from '@cueq/contracts';
import { addCalendarDays, berlinInstant } from '../../../shared/time/calendar-defaults';
import { formatDateTime, formatDay, formatNumber } from '../../../shared/time/format';

export interface WorkBlock {
  id: number;
  date: string;
  start: string;
  end: string;
  holiday: boolean;
}

/** An end at or before the start is on the next day. Throws if a time does not exist that day. */
export function ruleRequest(
  blocks: readonly WorkBlock[],
  targetHours: number,
  shiftWork: boolean,
): TimeRuleEvaluationRequest {
  const intervals = blocks.map(({ date, start, end }) => ({
    start: berlinInstant(date, start),
    end: berlinInstant(end <= start ? addCalendarDays(date, 1) : date, end),
    type: 'WORK' as const,
  }));
  return {
    week: blocks.map(({ date }) => date).sort()[0] ?? '',
    targetHours,
    timezone: 'Europe/Berlin',
    holidayDates: [
      ...new Set(blocks.filter(({ holiday }) => holiday).map(({ date }) => date)),
    ].sort(),
    shiftWork,
    intervals,
  };
}

const EXPLAINED = [
  'BREAK_DEFICIT',
  'REST_HOURS_DEFICIT',
  'MAX_DAILY_HOURS_EXCEEDED',
  'MAX_DAILY_HOURS_EXTENDED_RANGE',
  'MAX_WEEKLY_HOURS_EXCEEDED',
  'MAX_WEEKLY_HOURS_EXTENDED_RANGE',
  'OVERLAP',
] as const;
type ExplainedCode = (typeof EXPLAINED)[number];

interface Outcome {
  code: string;
  message: string;
  context?: Record<string, unknown>;
}

/** Which sentence explains an outcome, with its numbers in the reader's format. */
export function outcomeSentence(
  { code, context = {} }: Outcome,
  locale: string,
): { key: ExplainedCode; values: Record<string, string> } | null {
  const key = EXPLAINED.find((known) => known === code);
  if (!key) return null;
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(context)) {
    if (typeof value === 'number') values[name] = formatNumber(value, locale);
    else if (typeof value === 'string') {
      const show = value.includes('T') ? formatDateTime : name === 'day' ? formatDay : String;
      values[name] = show(value, locale);
    }
  }
  return { key, values };
}
