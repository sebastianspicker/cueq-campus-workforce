import { DEFAULT_REST_RULE } from '@cueq/policy';
import { expect, it } from 'vitest';
import {
  evaluateOnCallRestCompliance,
  groupWorkPeriods,
  mergeWorkIntervals,
  type WorkInterval,
} from './index.js';

const rest = (deploymentEnd: string) =>
  evaluateOnCallRestCompliance(
    {
      work: [],
      nextShiftStart: '2026-03-03T07:00:00.000Z',
      deployments: [{ start: '2026-03-02T18:00:00.000Z', end: deploymentEnd }],
    },
    { restRule: DEFAULT_REST_RULE },
  );

it('compares the exact rest after a deployment', () => {
  expect(rest('2026-03-02T20:00:00.000Z')).toMatchObject({
    compliant: true,
    restHoursAfterDeployment: 11,
  });
  expect(rest('2026-03-02T20:00:15.000Z')).toMatchObject({
    compliant: false,
    restHoursAfterDeployment: 10.99,
  });
});

const around = (previousWorkEnd: string, start: string, end: string) =>
  evaluateOnCallRestCompliance(
    {
      work: [{ start: '2026-03-02T12:00:00.000Z', end: previousWorkEnd }],
      nextShiftStart: '2026-03-03T08:00:00.000Z',
      deployments: [{ start, end }],
    },
    { restRule: DEFAULT_REST_RULE },
  );

it('counts a full rest taken between the previous work and the call-out', () => {
  expect(
    around('2026-03-02T16:00:00.000Z', '2026-03-03T05:00:00.000Z', '2026-03-03T06:00:00.000Z'),
  ).toMatchObject({ compliant: true, restHoursAfterDeployment: 2 });
  expect(
    around('2026-03-02T22:00:00.000Z', '2026-03-03T01:00:00.000Z', '2026-03-03T02:00:00.000Z'),
  ).toMatchObject({ compliant: false, restHoursAfterDeployment: 6 });
});

it('passes exactly the shifts that leave recorded work without a short rest', () => {
  const HOUR = 3_600_000;
  const base = Date.parse('2026-03-02T00:00:00.000Z');
  let seed = 7;
  const random = (max: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % max;
  };
  const span = (from: number, halfHours: number) => ({
    startMs: base + from * HOUR,
    endMs: base + from * HOUR + (halfHours * HOUR) / 2,
  });
  const hasShortRest = (intervals: WorkInterval[]) =>
    groupWorkPeriods(mergeWorkIntervals(intervals), { minRestMs: 11 * HOUR, minBreakMs: 0 })
      .shortRests.length > 0;
  const iso = ({ startMs, endMs }: WorkInterval) => ({
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
  });
  const seen = { compliant: 0, short: 0 };
  for (let round = 0; round < 4_000; round += 1) {
    const work = Array.from({ length: 1 + random(3) }, () => span(random(48), 1 + random(16)));
    const calls = Array.from({ length: random(4) }, () => span(random(60), 1 + random(6)));
    const next = span(56 + random(12), 8);
    const known = [...work, ...calls.map((call) => ({ ...call, isDeployment: true }))];
    // What was too short before is not this shift's doing.
    if (hasShortRest(known)) continue;

    const { compliant } = evaluateOnCallRestCompliance(
      {
        work: work.map(iso),
        deployments: calls.map(iso),
        nextShiftStart: iso(next).start,
        nextShiftEnd: iso(next).end,
      },
      { restRule: DEFAULT_REST_RULE },
    );
    expect(compliant, JSON.stringify([known.map(iso), iso(next)])).toBe(
      !hasShortRest([...known, next]),
    );
    seen[compliant ? 'compliant' : 'short'] += 1;
  }
  expect(Math.min(seen.compliant, seen.short)).toBeGreaterThan(200);
});
