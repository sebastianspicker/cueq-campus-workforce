/** Validates and classifies time intervals before rule evaluation. */
import { toViolation } from '../rule-outcomes/violation.js';
import type { RuleViolation } from '../types.js';
import { isWorkingTimeCategory } from '../constants.js';
import type { TimeRuleInterval } from './types.js';
import type { WorkInterval } from './work-periods.js';

type TimeSpan = Pick<WorkInterval, 'startMs' | 'endMs'>;

/** Takes booked pauses out of a work interval that contains them. */
function withoutPauses(work: WorkInterval, pauses: readonly TimeSpan[]): WorkInterval[] {
  const parts: WorkInterval[] = [];
  let { startMs } = work;
  for (const pause of pauses) {
    if (pause.endMs <= startMs || pause.startMs >= work.endMs) continue;
    if (pause.startMs > startMs) parts.push({ ...work, startMs, endMs: pause.startMs });
    startMs = pause.endMs;
  }
  if (startMs < work.endMs) parts.push({ ...work, startMs });
  return parts;
}

/**
 * Returns the sorted work intervals without booked pauses and records invalid ranges and overlaps
 * as violations.
 */
export function classifyWorkIntervals(
  intervals: readonly TimeRuleInterval[],
  violations: RuleViolation[],
): WorkInterval[] {
  const work: WorkInterval[] = [];
  const pauses: TimeSpan[] = [];
  for (const interval of intervals) {
    const startMs = Date.parse(interval.start);
    const endMs = Date.parse(interval.end);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      violations.push(
        toViolation({
          code: 'INVALID_INTERVAL',
          message: 'Interval end must be after start and both must be valid ISO datetimes.',
          context: { start: interval.start, end: interval.end, type: interval.type },
        }),
      );
    } else if (isWorkingTimeCategory(interval.type)) {
      work.push({ startMs, endMs, isDeployment: interval.type === 'DEPLOYMENT' });
    } else {
      pauses.push({ startMs, endMs });
    }
  }
  work.sort((left, right) => left.startMs - right.startMs);
  // Compared with the interval reaching furthest, not only the previous one, which it may cover.
  let longest: WorkInterval | undefined;
  for (const next of work) {
    if (longest && longest.endMs > next.startMs) {
      violations.push(
        toViolation({
          code: 'OVERLAP',
          message: 'Booking intervals overlap in time.',
          context: {
            currentStart: new Date(longest.startMs).toISOString(),
            currentEnd: new Date(longest.endMs).toISOString(),
            nextStart: new Date(next.startMs).toISOString(),
            nextEnd: new Date(next.endMs).toISOString(),
          },
        }),
      );
    }
    if (!longest || next.endMs > longest.endMs) longest = next;
  }
  pauses.sort((left, right) => left.startMs - right.startMs);
  return work.flatMap((interval) => withoutPauses(interval, pauses));
}
