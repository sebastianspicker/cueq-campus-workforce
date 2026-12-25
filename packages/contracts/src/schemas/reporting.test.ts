import { describe, expect, it } from 'vitest';
import * as reporting from './reporting.js';

const ORGANIZATION_UNIT_ID = 'c000000000000000000000001';

describe('reporting schema public barrel', () => {
  it('retains the complete runtime schema export inventory', () => {
    expect(Object.keys(reporting).sort()).toEqual(
      [
        'AuditEntriesQuerySchema',
        'AuditEntriesResultSchema',
        'AuditEntryItemSchema',
        'AuditSummaryQuerySchema',
        'AuditSummaryReportSchema',
        'ClosingCompletionQuerySchema',
        'ClosingCompletionReportSchema',
        'ComplianceSummaryQuerySchema',
        'ComplianceSummaryReportSchema',
        'CustomReportGroupBySchema',
        'CustomReportMetricSchema',
        'CustomReportOptionsSchema',
        'CustomReportPreviewQueryParamsSchema',
        'CustomReportPreviewQuerySchema',
        'CustomReportPreviewRowSchema',
        'CustomReportPreviewSchema',
        'CustomReportTypeSchema',
        'OeOvertimeQuerySchema',
        'OeOvertimeReportSchema',
        'ReportActionCountSchema',
        'ReportEntityTypeCountSchema',
        'ReportSuppressionSchema',
        'TeamAbsenceBucketSchema',
        'TeamAbsenceQuerySchema',
        'TeamAbsenceReportSchema',
      ].sort(),
    );
  });

  it.each([
    ['a window inside a month', '2026-03-02', '2026-03-16'],
    ['a cut-off end', '2026-03-01', '2026-03-30'],
    ['a February that ends early in a leap year', '2028-02-01', '2028-02-28'],
  ])('accepts absence reports for whole months only, not %s', (_case, from, to) => {
    const custom = { reportType: 'TEAM_ABSENCE', groupBy: 'NONE', metrics: ['days'], from, to };
    expect(reporting.TeamAbsenceQuerySchema.safeParse({ from, to }).success).toBe(false);
    expect(reporting.CustomReportPreviewQuerySchema.safeParse(custom).success).toBe(false);
    expect(reporting.CustomReportPreviewQueryParamsSchema.safeParse(custom).success).toBe(false);
    expect(reporting.OeOvertimeQuerySchema.safeParse({ from, to }).success).toBe(true);
  });

  it('accepts one or several whole months, including a leap February', () => {
    for (const [from, to] of [
      ['2026-03-01', '2026-03-31'],
      ['2027-12-01', '2028-02-29'],
      ['2028-01-01', '2028-12-31'],
    ])
      expect(reporting.TeamAbsenceQuerySchema.safeParse({ from, to }).success).toBe(true);
  });

  it('limits every report to 366 days', () => {
    const year = { from: '2028-01-01', to: '2028-12-31' };
    const longer = { from: '2028-01-01', to: '2029-01-01' };
    const custom = { reportType: 'OE_OVERTIME', groupBy: 'NONE', metrics: ['people'] };
    for (const schema of [
      reporting.OeOvertimeQuerySchema,
      reporting.ClosingCompletionQuerySchema,
      reporting.AuditSummaryQuerySchema,
      reporting.ComplianceSummaryQuerySchema,
    ]) {
      expect(schema.safeParse(year).success).toBe(true);
      expect(schema.safeParse(longer).success).toBe(false);
    }
    expect(reporting.CustomReportPreviewQuerySchema.safeParse({ ...custom, ...year }).success).toBe(
      true,
    );
    expect(
      reporting.CustomReportPreviewQuerySchema.safeParse({ ...custom, ...longer }).success,
    ).toBe(false);
    expect(
      reporting.TeamAbsenceQuerySchema.safeParse({ from: '2028-01-01', to: '2029-01-31' }).success,
    ).toBe(false);
  });

  it('keeps the organization-date query schemas as one shared schema instance with identical range errors', () => {
    expect(reporting.OeOvertimeQuerySchema).toBe(reporting.ClosingCompletionQuerySchema);
    expect(
      reporting.TeamAbsenceQuerySchema.parse({
        organizationUnitId: ORGANIZATION_UNIT_ID,
        from: '2026-03-01',
        to: '2026-03-31',
      }),
    ).toEqual({
      organizationUnitId: ORGANIZATION_UNIT_ID,
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(() =>
      reporting.ClosingCompletionQuerySchema.parse({ from: '2026-03-31', to: '2026-03-01' }),
    ).toThrow('to must be on or after from');
  });

  it('preserves custom preview coercion, cardinality, and nullable closing-unit behavior', () => {
    expect(
      reporting.CustomReportPreviewQueryParamsSchema.parse({
        reportType: 'TEAM_ABSENCE',
        groupBy: 'ORGANIZATION_UNIT',
        metrics: 'requests',
        from: '2026-03-01',
        to: '2026-03-31',
      }).metrics,
    ).toEqual(['requests']);
    expect(() =>
      reporting.CustomReportPreviewQuerySchema.parse({
        reportType: 'TEAM_ABSENCE',
        groupBy: 'NONE',
        metrics: ['requests', 'days', 'people', 'exported', 'completionRate'],
        from: '2026-03-01',
        to: '2026-03-31',
      }),
    ).toThrow();
    expect(
      reporting.ClosingCompletionReportSchema.parse({
        from: '2026-03-01',
        to: '2026-03-31',
        organizationUnitId: null,
        totals: { periods: 0, exported: 0, closed: 0, review: 0, open: 0, completionRate: 0 },
      }).organizationUnitId,
    ).toBeNull();
  });

  it('retains audit-entry defaults, coercion, and optional date-range validation', () => {
    expect(
      reporting.AuditEntriesQuerySchema.parse({ limit: '20', cursor: 'continuation' }),
    ).toMatchObject({
      limit: 20,
      cursor: 'continuation',
    });
    expect(() =>
      reporting.AuditEntriesQuerySchema.parse({
        from: '2026-03-31T00:00:00.000Z',
        to: '2026-03-01T00:00:00.000Z',
      }),
    ).toThrow('to must be on or after from');
  });
});
