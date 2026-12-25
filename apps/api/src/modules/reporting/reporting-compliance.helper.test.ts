import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { ReportingComplianceHelper } from './reporting-compliance.helper.js';

it('summarizes the audit log with one grouping instead of one scan per grouping', async () => {
  const queryRaw = vi.fn(async (strings: TemplateStringsArray) =>
    strings.join('?').includes('GROUP BY')
      ? [
          { action: 'BOOKING_CREATED', entityType: 'Booking', count: 4n },
          { action: 'REPORT_ACCESSED', entityType: 'ProjectReport', count: 2 },
          { action: 'REPORT_ACCESSED', entityType: 'Report', count: 3 },
          { action: 'UPDATED', entityType: 'Booking', count: 1 },
        ]
      : [{ uniqueActors: 7n }],
  );
  const helper = new ReportingComplianceHelper(
    { $queryRaw: queryRaw } as never,
    { appendAudit: vi.fn() } as never,
    { personForUser: async () => ({ id: 'actor' }) } as never,
  );

  await expect(
    helper.reportAuditSummary(
      { subject: 'hr', email: 'hr@example.test', role: Role.HR, claims: {} },
      { from: '2026-01-01', to: '2026-01-31' },
    ),
  ).resolves.toMatchObject({
    totals: { entries: 10, uniqueActors: 7, reportAccesses: 5, exportsTriggered: 0 },
    byAction: [
      { action: 'BOOKING_CREATED', count: 4 },
      { action: 'REPORT_ACCESSED', count: 5 },
      { action: 'UPDATED', count: 1 },
    ],
    byEntityType: [
      { entityType: 'Booking', count: 5 },
      { entityType: 'ProjectReport', count: 2 },
      { entityType: 'Report', count: 3 },
    ],
  });
  expect(queryRaw).toHaveBeenCalledTimes(2);
});

describe('compliance summary', () => {
  it('looks for the last verified backup without a lower bound', async () => {
    const verifiedAt = new Date('2026-02-28T12:00:00Z');
    const queries: Array<{ text: string; values: unknown[] }> = [];
    const prisma = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?');
        queries.push({ text, values });
        return text.includes('BACKUP_RESTORE_VERIFIED')
          ? [{ lastBackupRestoreVerifiedAt: verifiedAt }]
          : [];
      }),
    };
    const helper = new ReportingComplianceHelper(
      prisma as never,
      {} as never,
      { personForUser: vi.fn(async () => ({ id: 'actor' })) } as never,
    );
    Object.assign(helper, {
      assertCanReadSensitiveReports: vi.fn(),
      appendReportAccessAudit: vi.fn(),
      minGroupSize: () => 5,
    });

    const report = await helper.reportComplianceSummary({} as AuthenticatedIdentity, {
      from: '2026-03-01',
      to: '2026-03-31',
    });

    expect(report.operations.lastBackupRestoreVerifiedAt).toBe(verifiedAt.toISOString());
    const backup = queries.find((query) => query.text.includes('BACKUP_RESTORE_VERIFIED'));
    // Days start at midnight in Berlin; the bounds of closing periods are stored in UTC.
    const [first, end] = [new Date('2026-02-28T23:00:00Z'), new Date('2026-03-31T22:00:00Z')];
    expect(backup?.values).not.toContainEqual(first);
    expect(backup?.values).toContainEqual(end);
    const accesses = queries.find((query) => query.text.includes('REPORT_ACCESSED'));
    expect(accesses?.values.slice(0, 2)).toEqual([first, end]);
    const periods = queries.find((query) => query.text.includes('closing_periods'));
    expect(periods?.values).toEqual([
      new Date('2026-03-31T23:59:59.999Z'),
      new Date('2026-03-01T00:00:00.000Z'),
    ]);
  });
});
