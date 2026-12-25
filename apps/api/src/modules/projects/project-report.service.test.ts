import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ProjectReportService } from './project-report.service.js';
import { projectSummaryCsv, type ProjectEffortSummary } from './project-report-csv.js';

const actorId = 'actor-1';
const projectId = 'c00000000000000000000001';
const query = { from: '2026-01-01', to: '2026-01-31' };
const february = { from: '2026-02-01', to: '2026-02-28' };

type Allocation = { projectId: string; personId: string; month: string; minutes: number };

const effort = (month: string, people: string[], minutes = 60, project = projectId) =>
  people.map((personId): Allocation => ({ projectId: project, personId, month, minutes }));
const five = ['p1', 'p2', 'p3', 'p4', 'p5'];

/** Answers the report queries from memory, filtered by the project and months they bind. */
function service(allocations: Allocation[], budget: number | null = 10) {
  const statements: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async ({ sql, values }: { sql: string; values: unknown[] }) => {
      statements.push(sql);
      if (sql.includes('capability_grants')) return [{ id: projectId }];
      const rows = allocations.filter((row) => values.includes(row.projectId));
      if (!sql.includes('GROUP BY')) {
        const [from, to] = values.slice(-2) as [string, string];
        const inRange = rows.filter((row) => row.month >= from && row.month <= to);
        return [{ count: new Set(inRange.map((row) => row.personId)).size }];
      }
      expect(values).toContain(actorId);
      return [...new Set(rows.map((row) => row.month))].map((month) => {
        const inMonth = rows.filter((row) => row.month === month);
        const people = new Set(inMonth.map((row) => row.personId));
        return {
          month,
          everyone: people.size,
          others: people.size - (people.has(actorId) ? 1 : 0),
          minutes: BigInt(inMonth.reduce((sum, row) => sum + row.minutes, 0)),
        };
      });
    }),
    project: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        code: 'P1',
        name: 'Project 1',
        parentId: null,
        budgetHours: budget,
      })),
    },
  };
  const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
  const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
  return {
    reports: new ProjectReportService(prisma as never, audit as never),
    tx,
    audit,
    statements,
  };
}

describe('project effort reporting privacy', () => {
  it('answers without any count below the shared floor', async () => {
    const { reports, tx, audit } = service(effort('2026-01', five.slice(1)));

    await expect(reports.summary(actorId, projectId, query)).resolves.toMatchObject({
      suppression: { suppressed: true, minGroupSize: 5, population: null },
      totals: null,
    });
    const [entry] = audit.appendAudit.mock.calls[0] as [{ after: Record<string, unknown> }];
    expect(audit.appendAudit).toHaveBeenCalledWith(entry, tx);
    expect(entry).toMatchObject({ action: 'REPORT_ACCESSED', after: { suppressed: true } });
    expect(entry.after).not.toHaveProperty('population');
  });

  it('returns aggregate hours without individual rankings at the privacy floor', async () => {
    const { reports, statements } = service(effort('2026-01', five, 72));

    const summary = await reports.summary(actorId, projectId, query);
    expect(summary).toMatchObject({
      suppression: { suppressed: false, population: 5 },
      totals: { budgetHours: 10, recordedHours: 6, totalRecordedHours: 6, varianceHours: 4 },
    });
    expect(summary).not.toHaveProperty('people');
    expect(summary).not.toHaveProperty('rankings');
    expect(statements[1]).toContain(
      `b."startTime" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin'`,
    );
  });

  it.each([
    ['an instant', '2026-01-01T00:00:00.000Z', '2026-01-31T07:00:00.000Z'],
    ['a day inside the month', '2026-01-01', '2026-01-30'],
    ['a later start', '2026-01-02', '2026-01-31'],
    ['a reversed range', '2026-02-01', '2026-01-31'],
  ])('rejects %s, because two such ranges could be subtracted', async (_case, from, to) => {
    const { reports } = service(effort('2026-01', five));
    await expect(reports.summary(actorId, projectId, { from, to })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('does not count the reader as protection for the others', async () => {
    const { reports } = service(effort('2026-01', [actorId, 'p1', 'p2', 'p3', 'p4']));
    expect((await reports.summary(actorId, projectId, query)).totals).toBeNull();
  });

  it('compares the budget with all hours of the project, whatever months are requested', async () => {
    const { reports } = service(
      [...effort('2025-11', five, 10_800), ...effort('2026-01', five, 600)],
      1000,
    );
    const january = await reports.summary(actorId, projectId, query);
    expect(january.totals).toEqual({
      budgetHours: 1000,
      recordedHours: 50,
      totalRecordedHours: 950,
      varianceHours: 50,
    });
    const other = await reports.summary(actorId, projectId, february);
    expect(other.totals).toMatchObject({ recordedHours: 0, varianceHours: 50 });
  });
});

describe('combining project reports', () => {
  const allocations = [...effort('2026-01', five), ...effort('2026-02', ['p6'], 450)];

  it('cannot reach a hidden month through a longer range, the variance or the CSV file', async () => {
    const { reports } = service(allocations);
    const shown = await reports.summary(actorId, projectId, query);
    expect(shown.totals).toEqual({
      budgetHours: 10,
      recordedHours: 5,
      totalRecordedHours: null,
      varianceHours: null,
    });
    for (const range of [february, { from: query.from, to: february.to }]) {
      const hidden = await reports.summary(actorId, projectId, range);
      expect(hidden.totals).toBeNull();
      expect(hidden.suppression.population).toBeNull();
      const { csv } = await reports.csv(actorId, projectId, range);
      expect(csv.trimEnd().endsWith(',true,5,,,,,')).toBe(true);
    }
    const { csv } = await reports.csv(actorId, projectId, query);
    expect(csv.trimEnd().endsWith(',false,5,5,10,5,,')).toBe(true);
  });

  it('leaves subprojects out of the parent, so subtracting projects reveals nothing', async () => {
    const child = 'c00000000000000000000002';
    const own = effort('2026-01', five);
    const parentOf = (rows: Allocation[]) =>
      service(rows).reports.summary(actorId, projectId, query);
    const withChild = [...own, ...effort('2026-01', ['p9'], 450, child)];
    expect(await parentOf(withChild)).toEqual(await parentOf(own));
    expect((await service(withChild).reports.summary(actorId, child, query)).totals).toBeNull();
  });
});

describe('project effort CSV', () => {
  it('escapes spreadsheet formulas in CSV text fields', () => {
    const summary: ProjectEffortSummary = {
      projectId,
      code: '=cmd',
      name: '+project',
      parentId: null,
      ...query,
      suppression: { suppressed: true, minGroupSize: 5, population: null },
      totals: null,
    };

    expect(projectSummaryCsv(summary)).toContain("'=cmd,'+project");
  });

  it('writes negative numbers as numbers and neutralises tab-led text', () => {
    const summary: ProjectEffortSummary = {
      projectId,
      code: '\tcmd',
      name: 'over budget',
      parentId: null,
      ...query,
      suppression: { suppressed: false, minGroupSize: 5, population: 5 },
      totals: {
        budgetHours: 10,
        recordedHours: 13.5,
        totalRecordedHours: 13.5,
        varianceHours: -3.5,
      },
    };

    const csv = projectSummaryCsv(summary);
    expect(csv).toContain(',-3.5');
    expect(csv).not.toContain("'-3.5");
    expect(csv).toContain("'\tcmd");
  });
});
