/** Tries to recover hidden absences by combining every report a reader can request. */
import { Role } from '@cueq/database';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { customReportPreview } from './custom-report.helper.js';
import { ReportingAnalyticsHelper } from './reporting-analytics.helper.js';

const MIN = 5;
const MONTHS = [
  { from: '2026-01-01', to: '2026-01-31' },
  { from: '2026-02-01', to: '2026-02-28' },
  { from: '2026-03-01', to: '2026-03-31' },
];
const TYPES = ['ANNUAL_LEAVE', 'SICK', 'SPECIAL_LEAVE', 'TRAINING'];
const PARENT = 'c00000000000000000000001';
const CHILD = 'c00000000000000000000002';
const admin: AuthenticatedIdentity = {
  subject: 'admin',
  email: 'admin@example.test',
  role: Role.ADMIN,
  claims: {},
};

type Absence = {
  personId: string;
  unitId: string;
  type: string;
  startDate: Date;
  endDate: Date;
  days: number;
  workingDays: number[];
  holidayDates: string[];
  region: string | null;
};

const absence = (
  unitId: string,
  personId: string,
  type: string,
  start: string,
  end: string,
  days: number,
): Absence => ({
  personId,
  unitId,
  type,
  startDate: new Date(`${start}T00:00:00.000Z`),
  endDate: new Date(`${end}T00:00:00.000Z`),
  days,
  workingDays: [1, 2, 3, 4, 5],
  holidayDates: [],
  region: null,
});

/** Answers the report queries from memory, filtered by the unit and dates they bind. */
function reports(absences: Absence[]) {
  const members = Array.from({ length: 12 }, (_, index) => ({
    personId: `m${index}`,
    employmentStartDate: null,
    employmentEndDate: null,
    effectiveFrom: null,
    effectiveTo: null,
  }));
  const $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (!strings.join('?').includes('FROM "absences"')) return members;
    const [to, from] = values.filter((value) => value instanceof Date);
    return absences.filter(
      (row) => values.includes(row.unitId) && row.startDate <= to! && row.endDate >= from!,
    );
  };
  return new ReportingAnalyticsHelper(
    { $queryRaw } as never,
    { appendAudit: async () => undefined } as never,
    { personForUser: async () => ({ id: 'admin', organizationUnitId: PARENT }) } as never,
    { minGroupSize: () => MIN } as never,
  );
}

const RANGES = MONTHS.flatMap((_, first) =>
  MONTHS.slice(first).map((__, length) => ({ first, last: first + length })),
);

function bounds({ first, last }: { first: number; last: number }) {
  return { from: MONTHS[first]!.from, to: MONTHS[last]!.to };
}

function rank(input: number[][]) {
  const rows = input.map((row) => [...row]);
  let found = 0;
  for (let column = 0; column < (rows[0]?.length ?? 0); column += 1) {
    const pivot = rows.findIndex((row, index) => index >= found && Math.abs(row[column]!) > 1e-9);
    if (pivot < 0) continue;
    [rows[found], rows[pivot]] = [rows[pivot]!, rows[found]!];
    const lead = rows[found]!;
    for (let index = found + 1; index < rows.length; index += 1) {
      const factor = rows[index]![column]! / lead[column]!;
      rows[index] = rows[index]!.map((value, at) => value - factor * lead[at]!);
    }
    found += 1;
  }
  return found;
}

/** Reproducible pseudo-random numbers in [0, 1). */
function random(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

describe('combining absence reports', () => {
  it('cannot isolate a small group by any sums and differences of month, range and type totals', async () => {
    let shownReports = 0;
    let mergedReports = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const next = random(seed);
      const contributors = MONTHS.map(() =>
        TYPES.map(() => {
          const size = next() < 0.25 ? 0 : 1 + Math.floor(next() * 8);
          const offset = Math.floor(next() * 12);
          return Array.from({ length: size }, (_, index) => `m${(offset + index) % 12}`);
        }),
      );
      const helper = reports(
        contributors.flatMap((month, at) =>
          month.flatMap((people, type) =>
            people.map((person) =>
              absence(PARENT, person, TYPES[type]!, MONTHS[at]!.from, MONTHS[at]!.from, 1),
            ),
          ),
        ),
      );
      // Every published number is a sum over unknown cells, one cell per month and type.
      const equation = (range: { first: number; last: number }, types: string[]) =>
        MONTHS.flatMap((_, month) =>
          TYPES.map((type) =>
            month >= range.first && month <= range.last && types.includes(type) ? 1 : 0,
          ),
        );
      const known: number[][] = [equation({ first: 0, last: 0 }, [])];
      for (const range of RANGES) {
        const report = await helper.reportTeamAbsence(admin, bounds(range));
        if (!report.totals) continue;
        shownReports += 1;
        known.push(equation(range, TYPES));
        const shown = report.buckets.map((bucket) => bucket.type);
        const merged = shown.includes('OTHER');
        if (merged) mergedReports += 1;
        // Without a merged bucket the reader also learns that every missing type is zero.
        for (const type of TYPES)
          if (shown.includes(type) || !merged) known.push(equation(range, [type]));
      }
      const knownRank = rank(known);
      for (const [month, cells] of contributors.entries()) {
        for (let subset = 1; subset < 1 << TYPES.length; subset += 1) {
          const types = TYPES.filter((_, index) => subset & (1 << index));
          const people = new Set(cells.filter((_, index) => subset & (1 << index)).flat());
          if (people.size === 0 || people.size >= MIN) continue;
          const derivable =
            rank([...known, equation({ first: month, last: month }, types)]) === knownRank;
          const zeroTypesOnly = types.every((type) => cells[TYPES.indexOf(type)]!.length === 0);
          expect(derivable && !zeroTypesOnly, `seed ${seed}, month ${month}, ${types}`).toBe(false);
        }
      }
    }
    expect(shownReports).toBeGreaterThan(100);
    expect(mergedReports).toBeGreaterThan(50);
  });

  it('adds up to its months, so an absence across a month end cannot be read from a difference', async () => {
    const helper = reports([
      ...['m1', 'm2', 'm3', 'm4', 'm5'].flatMap((person) => [
        absence(PARENT, person, 'ANNUAL_LEAVE', '2026-01-05', '2026-01-06', 2),
        absence(PARENT, person, 'ANNUAL_LEAVE', '2026-02-09', '2026-02-10', 2),
      ]),
      absence(PARENT, 'm6', 'ANNUAL_LEAVE', '2026-01-29', '2026-02-03', 3.5),
    ]);
    const both = await helper.reportTeamAbsence(admin, bounds({ first: 0, last: 1 }));
    const january = await helper.reportTeamAbsence(admin, bounds({ first: 0, last: 0 }));
    const february = await helper.reportTeamAbsence(admin, bounds({ first: 1, last: 1 }));
    expect(both.totals).toEqual({
      requests: january.totals!.requests + february.totals!.requests,
      days: january.totals!.days + february.totals!.days,
    });
  });

  it('keeps a parent unit free of its child, so subtracting units reveals nothing', async () => {
    const own = ['m1', 'm2', 'm3', 'm4', 'm5'].map((person) =>
      absence(PARENT, person, 'ANNUAL_LEAVE', '2026-01-05', '2026-01-05', 1),
    );
    const child = absence(CHILD, 'm9', 'SICK', '2026-01-07', '2026-01-08', 2);
    const month = bounds({ first: 0, last: 0 });
    const parentOf = async (rows: Absence[]) =>
      reports(rows).reportTeamAbsence(admin, { ...month, organizationUnitId: PARENT });
    expect(await parentOf([...own, child])).toEqual(await parentOf(own));
    expect(
      await reports([...own, child]).reportTeamAbsence(admin, {
        ...month,
        organizationUnitId: CHILD,
      }),
    ).toMatchObject({ suppression: { suppressed: true, population: null }, totals: null });
  });

  it('gives the custom report the same numbers, and none for a hidden range', async () => {
    const helper = reports([
      ...['m1', 'm2', 'm3', 'm4', 'm5'].map((person) =>
        absence(PARENT, person, 'ANNUAL_LEAVE', '2026-01-05', '2026-01-05', 1),
      ),
      absence(PARENT, 'm6', 'SICK', '2026-02-16', '2026-02-18', 3),
    ]);
    const custom = { reportType: 'TEAM_ABSENCE', groupBy: 'NONE', metrics: ['requests', 'days'] };
    const preview = (range: { first: number; last: number }) =>
      customReportPreview(helper, admin, { ...custom, ...bounds(range) });

    expect((await preview({ first: 0, last: 0 })).rows).toEqual([
      { group: PARENT, metrics: { requests: 5, days: 5 } },
    ]);
    for (const range of [
      { first: 1, last: 1 },
      { first: 0, last: 1 },
      { first: 0, last: 2 },
    ]) {
      const hidden = await preview(range);
      expect(hidden.rows).toEqual([]);
      expect(hidden.suppression).toEqual({ suppressed: true, minGroupSize: MIN, population: null });
    }
    await expect(
      customReportPreview(helper, admin, { ...custom, from: '2026-02-01', to: '2026-02-16' }),
    ).rejects.toThrow('whole calendar months');
  });
});
