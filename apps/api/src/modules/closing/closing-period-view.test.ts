import { ClosingStatus, Role } from '@cueq/database';
import { ClosingExportListSchema, ClosingPeriodSchema } from '@cueq/contracts';
import { describe, expect, it, vi } from 'vitest';
import { ClosingDomainService } from './closing-domain.service.js';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const at = (value: string) => new Date(value);

function period(n: number, over: Record<string, unknown> = {}) {
  return {
    id: id(n),
    organizationUnitId: null,
    organizationUnit: null,
    periodStart: at('2026-03-01T00:00:00Z'),
    periodEnd: at('2026-03-31T23:59:59Z'),
    status: ClosingStatus.EXPORTED,
    exportRuns: [],
    closedAt: null,
    closedById: null,
    leadApprovedAt: null,
    leadApprovedById: null,
    leadApprovalOverrideReason: null,
    reopenedAt: null,
    hrApprovedAt: null,
    hrApprovedById: null,
    lockedAt: null,
    lockSource: null,
    createdAt: at('2026-03-01T00:00:00Z'),
    updatedAt: at('2026-04-01T00:00:00Z'),
    ...over,
  };
}

const run = (n: number, format: string, exportedAt: string) => ({
  id: id(n),
  format,
  recordCount: 2,
  checksum: `sum-${n}`,
  exportedAt: at(exportedAt),
});

const request = (n: number, periodId: string, createdAt: string) => ({
  id: id(n),
  entityId: periodId,
  status: 'PENDING',
  reason: `reason ${n}`,
  requesterId: id(90),
  createdAt: at(createdAt),
});

const march = period(1, {
  organizationUnitId: id(50),
  organizationUnit: { name: 'Library' },
  closedAt: at('2026-04-10T00:00:00Z'),
  leadApprovedById: id(91),
  hrApprovedById: id(92),
  exportRuns: [
    run(11, 'CSV_V2', '2026-04-05T00:00:00Z'),
    run(12, 'CSV_V3', '2026-04-11T00:00:00Z'),
    run(13, 'XML_V3', '2026-04-12T00:00:00Z'),
  ],
});
const april = period(2);

function serviceWith(periods: unknown[]) {
  const findPeriods = vi.fn(async (_args: unknown) => periods);
  const findRequests = vi.fn(async () => [
    // Newest first, as asked of the database; the last one belongs to the round before.
    request(22, id(1), '2026-04-20T00:00:00Z'),
    request(21, id(1), '2026-04-15T00:00:00Z'),
    request(20, id(1), '2026-04-07T00:00:00Z'),
  ]);
  const findPeople = vi.fn(async () =>
    [90, 91, 92].map((n) => ({ id: id(n), firstName: 'Person', lastName: String(n) })),
  );
  const service = new ClosingDomainService(
    {
      closingPeriod: { findMany: findPeriods },
      workflowInstance: { findMany: findRequests },
      person: { findMany: findPeople },
    } as never,
    { personForUser: async () => ({ id: id(99), organizationUnitId: id(50) }) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, findPeriods, findRequests, findPeople };
}

describe('closing periods as the screen shows them', () => {
  it('names units and people, numbers every run and lists this round of requests', async () => {
    const f = serviceWith([march, april]);
    const [first, second] = ClosingPeriodSchema.array().parse(
      await f.service.listClosingPeriods({ role: Role.HR } as never),
    );

    expect(first).toMatchObject({
      organizationUnitName: 'Library',
      leadApprovedByName: 'Person 91',
      hrApprovedByName: 'Person 92',
    });
    expect(second).toMatchObject({
      organizationUnitName: null,
      leadApprovedByName: null,
      hrApprovedByName: null,
      exportRuns: [],
      corrections: [],
    });
    expect(first?.exportRuns.map((r) => [r.format, r.revision, r.isCurrent])).toEqual([
      ['XML_V3', 3, true],
      ['CSV_V3', 2, true],
      ['CSV_V2', 1, false],
    ]);
    expect(first?.corrections).toEqual([
      expect.objectContaining({ id: id(22), requesterName: 'Person 90', reason: 'reason 22' }),
      expect.objectContaining({ id: id(21) }),
    ]);
    // A fixed number of statements however many periods there are.
    expect(f.findPeople).toHaveBeenCalledTimes(1);
    expect(f.findRequests).toHaveBeenCalledTimes(1);
  });

  it('says whether an early start of the review is allowed', async () => {
    const read = async () =>
      (await serviceWith([march]).service.listClosingPeriods({ role: Role.HR } as never))[0] as {
        earlyStartAllowed?: boolean;
      };
    expect((await read()).earlyStartAllowed).toBe(false);
    vi.stubEnv('CLOSING_ALLOW_MANUAL_REVIEW_START', 'true');
    expect((await read()).earlyStartAllowed).toBe(true);
    vi.unstubAllEnvs();
  });

  it('keeps one current run when the latest approval added no file', async () => {
    const f = serviceWith([{ ...march, closedAt: at('2026-05-01T00:00:00Z') }]);
    const [first] = await f.service.listClosingPeriods({ role: Role.HR } as never);
    expect(first?.exportRuns.filter((r) => r.isCurrent).map((r) => r.format)).toEqual(['XML_V3']);
  });

  it('gives payroll the exported months and their files, nothing else', async () => {
    const f = serviceWith([march]);
    const result = await f.service.listExports({ role: Role.PAYROLL } as never, {});

    expect(f.findPeriods).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: ClosingStatus.EXPORTED } }),
    );
    expect(result).toEqual(ClosingExportListSchema.parse(result));
    expect(Object.keys(result[0] ?? {}).sort()).toEqual([
      'closingPeriodId',
      'exportRuns',
      'organizationUnitId',
      'organizationUnitName',
      'periodEnd',
      'periodStart',
    ]);
    expect(f.findRequests).not.toHaveBeenCalled();
    await expect(
      f.service.listExports({ role: Role.TEAM_LEAD } as never, {}),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      f.service.listClosingPeriods({ role: Role.PAYROLL } as never),
    ).rejects.toMatchObject({ status: 403 });
  });
});
