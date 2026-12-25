import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import type { PersonHelper } from '../people/public.js';
import { reportOeOvertime, reportTeamAbsence } from './reporting-analytics-reports.helper.js';
import type { ReportingComplianceHelper } from './reporting-compliance.helper.js';

describe('reporting aggregation', () => {
  it('uses one effective-appointment aggregate and a distinct-person overtime population', async () => {
    const rawQueries: Array<{ sql: string; values: unknown[] }> = [];
    const queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      rawQueries.push({ sql: strings.join('?'), values });
      return [
        {
          people: 6,
          totalBalanceHours: '30.03',
          totalOvertimeHours: '12.12',
          invalidAccounts: 0,
        },
      ];
    });
    const appendAudit = vi.fn(async () => undefined);

    const result = await reportOeOvertime(
      {
        prisma: { $queryRaw: queryRaw } as unknown as PrismaService,
        auditHelper: { appendAudit } as unknown as AuditHelper,
        personHelper: {
          personForUser: async () => ({ id: 'actor', organizationUnitId: 'ou-1' }),
        } as unknown as PersonHelper,
        complianceHelper: { minGroupSize: () => 5 } as ReportingComplianceHelper,
      },
      {
        subject: 'actor-user',
        email: 'actor@example.test',
        role: Role.HR,
        claims: {},
      },
      { from: '2026-01-01', to: '2026-01-31' },
    );

    expect(result).toMatchObject({
      suppression: { suppressed: false, population: 6 },
      totals: {
        people: 6,
        totalBalanceHours: 30.03,
        totalOvertimeHours: 12.12,
        avgBalanceHours: 5,
      },
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(rawQueries[0]?.sql).toContain('COUNT(DISTINCT "personId") FILTER (WHERE eligible)');
    expect(rawQueries[0]?.sql).toContain('FROM "employment_terms" AS term');
    expect(rawQueries[0]?.sql).toContain('term."effectiveTo" >= account."periodEnd"');
    // An account split by a transfer ends exclusively, so neither the receiving unit's term nor
    // a window that starts on that day may touch it.
    expect(rawQueries[0]?.sql).toContain('account."periodEnd" > ?');
    expect(rawQueries[0]?.sql).toContain('term."effectiveFrom" < account."periodEnd"');
    expect(rawQueries[0]?.sql).not.toContain('person."organizationUnitId"');
    expect(rawQueries[0]?.values).toHaveLength(4);
    expect(appendAudit).toHaveBeenCalledTimes(1);
  });

  it('requires reconciliation instead of allocating one account across term boundaries', async () => {
    const queryRaw = vi.fn(async () => [
      {
        people: 0,
        totalBalanceHours: 0,
        totalOvertimeHours: 0,
        invalidAccounts: 1,
      },
    ]);
    const appendAudit = vi.fn(async () => undefined);

    await expect(
      reportOeOvertime(
        {
          prisma: { $queryRaw: queryRaw } as unknown as PrismaService,
          auditHelper: { appendAudit } as unknown as AuditHelper,
          personHelper: {
            personForUser: async () => ({ id: 'actor', organizationUnitId: 'ou-1' }),
          } as unknown as PersonHelper,
          complianceHelper: { minGroupSize: () => 5 } as ReportingComplianceHelper,
        },
        {
          subject: 'actor-user',
          email: 'actor@example.test',
          role: Role.HR,
          claims: {},
        },
        { from: '2026-01-01', to: '2026-01-31' },
      ),
    ).rejects.toMatchObject({
      response: { code: 'TIME_ACCOUNT_RECONCILIATION_REQUIRED' },
    });
    expect(appendAudit).not.toHaveBeenCalled();
  });

  const absenceRow = (
    personId: string,
    type: string,
    startDate: string,
    endDate: string,
    days: string,
  ) => ({
    personId,
    type,
    startDate: new Date(`${startDate}T00:00:00Z`),
    endDate: new Date(`${endDate}T00:00:00Z`),
    days,
    workingDays: [1, 2, 3, 4, 5],
    holidayDates: [],
  });

  const member = (personId: string) => ({
    personId,
    employmentStartDate: null as Date | null,
    employmentEndDate: null as Date | null,
    effectiveFrom: null as Date | null,
    effectiveTo: null as Date | null,
  });

  async function teamAbsence(
    absences: ReturnType<typeof absenceRow>[],
    members = ['m1', 'm2', 'm3', 'm4', 'm5'].map(member),
    range = { from: '2026-01-01', to: '2026-01-31' },
  ) {
    const rawQueries: Array<{ sql: string; values: unknown[] }> = [];
    const queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      rawQueries.push({ sql, values });
      return sql.includes('FROM "absences"') ? absences : members;
    });
    const appendAudit = vi.fn(async () => undefined);
    const result = await reportTeamAbsence(
      {
        prisma: { $queryRaw: queryRaw } as unknown as PrismaService,
        auditHelper: { appendAudit } as unknown as AuditHelper,
        personHelper: {
          personForUser: async () => ({ id: 'actor', organizationUnitId: 'ou-1' }),
        } as unknown as PersonHelper,
        complianceHelper: { minGroupSize: () => 5 } as ReportingComplianceHelper,
      },
      { subject: 'actor-user', email: 'actor@example.test', role: Role.HR, claims: {} },
      range,
    );
    return { result, rawQueries, appendAudit };
  }

  const january = (type: string, ...people: string[]) =>
    people.map((id) => absenceRow(id, type, '2026-01-05', '2026-01-06', '2'));
  const february = (type: string, ...people: string[]) =>
    people.map((id) => absenceRow(id, type, '2026-02-02', '2026-02-02', '1'));
  const quarterStart = { from: '2026-01-01', to: '2026-02-28' };

  it('counts tracked roles only and attributes absences through their appointment terms', async () => {
    const { result, rawQueries, appendAudit } = await teamAbsence([
      ...january('SICK', 'p1', 'p3', 'p4', 'p6', 'p7'),
      ...january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5'),
    ]);

    expect(result).toMatchObject({
      suppression: { suppressed: false, population: 5 },
      totals: { requests: 10, days: 20 },
      buckets: [
        { type: 'ANNUAL_LEAVE', requests: 5, days: 10 },
        { type: 'SICK', requests: 5, days: 10 },
      ],
    });
    // Both queries use the same time-tracked population as time accounts and closing.
    expect(rawQueries).toHaveLength(2);
    for (const { sql, values } of rawQueries) {
      expect(sql).toContain('person."role"::text = ANY(?)');
      expect(values).toContainEqual(['EMPLOYEE', 'SHIFT_PLANNER']);
    }
    expect(rawQueries[1]?.sql).toContain('term."assignmentId" = absence."assignmentId"');
    expect(rawQueries[1]?.sql).toContain('other_term."organizationUnitId" <>');
    expect(rawQueries[1]?.sql).toContain(`absence."status"::text = 'APPROVED'`);
    expect(appendAudit).toHaveBeenCalledTimes(1);
  });

  it('counts only working days inside the report window for a cross-month absence', async () => {
    // Thu 29 Jan - Tue 3 Feb: Thu and Fri fall in January.
    const rows = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) =>
      absenceRow(id, 'ANNUAL_LEAVE', '2026-01-29', '2026-02-03', '4'),
    );
    const { result } = await teamAbsence(rows);
    expect(result.totals).toEqual({ requests: 5, days: 10 });
    expect(result.buckets).toEqual([{ type: 'ANNUAL_LEAVE', requests: 5, days: 10 }]);
  });

  it('answers without any count when fewer people than the minimum group contributed', async () => {
    const { result, appendAudit } = await teamAbsence(january('SICK', 'p1'));
    expect(result).toMatchObject({
      suppression: { suppressed: true, population: null },
      totals: null,
      buckets: [],
    });
    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ after: expect.objectContaining({ suppressed: true }) }),
    );
  });

  it('does not count the reader, who knows their own days', async () => {
    const withReader = await teamAbsence(january('SICK', 'actor', 'p1', 'p2', 'p3', 'p4'));
    expect(withReader.result.totals).toBeNull();
    const fiveOthers = await teamAbsence(january('SICK', 'actor', 'p1', 'p2', 'p3', 'p4', 'p5'));
    expect(fiveOthers.result.totals).toEqual({ requests: 6, days: 12 });
  });

  it('suppresses a range when one of its months has too few contributors', async () => {
    const { result } = await teamAbsence(
      [...january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5'), ...february('SICK', 'p6')],
      undefined,
      quarterStart,
    );
    expect(result.suppression).toEqual({ suppressed: true, minGroupSize: 5, population: null });
    expect(result.totals).toBeNull();
  });

  it('shows a month without absences as zero, because it identifies nobody', async () => {
    const { result } = await teamAbsence(
      january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5'),
      undefined,
      quarterStart,
    );
    expect(result.totals).toEqual({ requests: 5, days: 10 });
  });

  it('suppresses a range when the unit was too small in one of its months', async () => {
    const leaver = {
      ...member('m5'),
      employmentEndDate: new Date('2026-01-31T00:00:00.000Z'),
    };
    const members = [...['m1', 'm2', 'm3', 'm4'].map(member), leaver];
    const rows = january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5');
    expect((await teamAbsence(rows, members)).result.totals).toEqual({ requests: 5, days: 10 });
    expect((await teamAbsence(rows, members, quarterStart)).result.totals).toBeNull();
  });

  it('merges a single rare type with the next one, so that total minus shown reveals nothing', async () => {
    const leave = january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7');
    const training = january('TRAINING', 'p1', 'p2', 'p3', 'p4', 'p5');
    const { result } = await teamAbsence([...leave, ...training, ...january('SICK', 'p8')]);
    expect(result.buckets).toEqual([
      { type: 'ANNUAL_LEAVE', requests: 7, days: 14 },
      { type: 'OTHER', requests: 6, days: 12 },
    ]);

    // A range must not show TRAINING as zero in a month whose own report only says OTHER.
    const range = await teamAbsence(
      [
        ...january('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'),
        ...january('SPECIAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5'),
        ...january('SICK', 'p8'),
        ...february('ANNUAL_LEAVE', 'p1', 'p2', 'p3', 'p4', 'p5'),
        ...february('TRAINING', 'p1', 'p2', 'p3', 'p4', 'p5'),
      ],
      undefined,
      quarterStart,
    );
    expect(range.result.buckets).toEqual([
      { type: 'ANNUAL_LEAVE', requests: 11, days: 17 },
      { type: 'OTHER', requests: 11, days: 17 },
    ]);

    const onlyLeaveAndSick = await teamAbsence([...leave, ...january('SICK', 'p8')]);
    expect(onlyLeaveAndSick.result.buckets).toEqual([{ type: 'OTHER', requests: 8, days: 16 }]);
  });
});
