/** Evaluates whether a shift leaves the minimum rest around on-call deployments. */
import type { RestRule } from '@cueq/policy';
import { parseIsoDateTime } from '../calendar/date-parsing.js';
import type { CoreOnCallRestContract } from '../generated/schema-contracts.js';
import { roundToTwo } from '../numerical/precision.js';
import { toViolation } from '../rule-outcomes/violation.js';
import type { RuleViolation } from '../types.js';
import { groupWorkPeriods, mergeWorkIntervals, type WorkInterval } from './work-periods.js';

const HOUR_MS = 3_600_000;

export type OnCallRestInput = CoreOnCallRestContract['input'];

export type OnCallRestResult = Omit<CoreOnCallRestContract['output'], 'violations'> & {
  violations: RuleViolation[];
};

const toInterval = ({ start, end }: { start: string; end: string }): WorkInterval => ({
  startMs: parseIsoDateTime(start).getTime(),
  endMs: parseIsoDateTime(end).getTime(),
});

/**
 * Judges the shift with the calculation that also judges recorded work, so a plan that passes here
 * passes the monthly closing. Reported is only a rest that is too short because of this shift.
 */
export function evaluateOnCallRestCompliance(
  input: OnCallRestInput,
  policy: { restRule: RestRule },
): OnCallRestResult {
  const { restRule } = policy;
  const minimumRestHours = restRule.minRestHours;
  const startMs = parseIsoDateTime(input.nextShiftStart).getTime();
  // Without a known end the shift counts as one of its own, not as the second part of another.
  const endMs = input.nextShiftEnd
    ? parseIsoDateTime(input.nextShiftEnd).getTime()
    : startMs + 24 * HOUR_MS;
  const known = [
    ...input.work.map(toInterval),
    ...input.deployments.map((call) => ({ ...toInterval(call), isDeployment: true })),
  ];
  const shortRests = (intervals: WorkInterval[]) =>
    groupWorkPeriods(mergeWorkIntervals(intervals), {
      minRestMs: minimumRestHours * HOUR_MS,
      minBreakMs: 0,
    }).shortRests;
  const before = shortRests(known);
  const deficit = shortRests([...known, { startMs, endMs }]).find(
    (rest) =>
      !before.some(
        (other) =>
          other.previousEndMs === rest.previousEndMs && other.nextStartMs === rest.nextStartMs,
      ),
  );

  const lastEndMs = Math.max(
    ...known.filter((entry) => entry.startMs < startMs).map((entry) => entry.endMs),
  );
  const { previousEndMs, nextStartMs } = deficit ?? {
    previousEndMs: Math.min(lastEndMs, startMs),
    nextStartMs: startMs,
  };
  const restHours = Number.isFinite(previousEndMs) ? (nextStartMs - previousEndMs) / HOUR_MS : 0;
  // A rest that is seconds short is rounded down, so it never looks long enough.
  const restHoursAfterDeployment =
    restHours >= minimumRestHours ? roundToTwo(restHours) : Math.floor(restHours * 100) / 100;

  return {
    restHoursAfterDeployment,
    minimumRestHours,
    compliant: !deficit,
    violations: deficit
      ? [
          toViolation({
            code: 'ONCALL_REST_DEFICIT',
            message: `Rest is ${restHoursAfterDeployment}h and below required ${minimumRestHours}h.`,
            ruleId: restRule.id,
            ruleName: restRule.name,
            context: {
              deploymentEnd: new Date(previousEndMs).toISOString(),
              nextShiftStart: new Date(nextStartMs).toISOString(),
            },
          }),
        ]
      : [],
  };
}
