import { LeaveBalanceSchema } from '@cueq/contracts';
import { DEFAULT_LEAVE_RULE } from '@cueq/policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { LeaveBalanceHelper } from './leave-balance.helper.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const leave = (from: string, to: string, status = 'APPROVED') => ({
  startDate: day(from),
  endDate: day(to),
  status,
});
const user = (role: string) => ({ role }) as AuthenticatedIdentity;

function term(overrides: Record<string, unknown> = {}) {
  return {
    id: 'term-1',
    assignmentId: 'cassignment00000000000001',
    organizationUnitId: 'unit-1',
    effectiveFrom: null,
    effectiveTo: null,
    weeklyHours: 39.83,
    workTimeModel: null,
    workingDays: [1, 2, 3, 4, 5],
    holidayCalendar: { holidayDates: [], region: 'DE-NW' },
    employmentGroup: { leavePolicy: DEFAULT_LEAVE_RULE },
    ...overrides,
  };
}

function setup(
  options: {
    assignment?: Record<string, unknown>;
    terms?: ReturnType<typeof term>[];
    absences?: ReturnType<typeof leave>[];
    actor?: { id: string; organizationUnitId: string };
  } = {},
) {
  const assignment = {
    id: 'cassignment00000000000001',
    personId: 'cperson000000000000000001',
    employmentStartDate: day('2026-01-01'),
    employmentEndDate: null,
    openingLeaveYear: null,
    openingLeaveDays: null,
    createdAt: day('2026-01-01'),
    ...options.assignment,
  };
  const terms = options.terms ?? [term()];
  const prisma = {
    employmentTerm: {
      findMany: vi.fn().mockResolvedValue(terms),
      findFirst: vi.fn(({ where }: { where: { organizationUnitId: string } }) =>
        Promise.resolve(
          terms.find((entry) => entry.organizationUnitId === where.organizationUnitId) ?? null,
        ),
      ),
    },
    absence: {
      findMany: vi.fn(
        ({
          where,
        }: {
          where: {
            status: string | { in: string[] };
            startDate: { lt: Date };
          };
        }) =>
          Promise.resolve(
            (options.absences ?? []).filter(
              (entry) =>
                (typeof where.status === 'string'
                  ? entry.status === where.status
                  : where.status.in.includes(entry.status)) && entry.startDate < where.startDate.lt,
            ),
          ),
      ),
    },
    leaveAdjustment: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const helper = new LeaveBalanceHelper(
    prisma as never,
    {
      personForUser: vi
        .fn()
        .mockResolvedValue(
          options.actor ?? { id: 'cperson000000000000000001', organizationUnitId: 'unit-1' },
        ),
    } as never,
    {
      selectAssignment: vi.fn((personId: string) => Promise.resolve({ ...assignment, personId })),
      resolveInterval: vi.fn().mockResolvedValue({ assignment, term: terms[0] }),
    } as never,
  );
  const balance = (year: number, asOfDate = `${year}-12-31`) =>
    helper.leaveBalance(user('EMPLOYEE'), year, asOfDate);
  return { helper, balance };
}

describe('LeaveBalanceHelper', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    { weeklyHours: 19.915, workingDays: [1, 2, 3, 4, 5], entitlement: 30 },
    { weeklyHours: 39.83, workingDays: [1, 2, 3, 4], entitlement: 24 },
  ])(
    'counts working days per week, not hours: $weeklyHours h',
    async ({ weeklyHours, workingDays, entitlement }) => {
      const { balance } = setup({ terms: [term({ weeklyHours, workingDays })] });
      expect((await balance(2026)).entitlement).toBe(entitlement);
    },
  );

  it('carries leave from the year before last through the chain of years', async () => {
    const { balance } = setup({
      assignment: { employmentStartDate: day('2024-01-01'), createdAt: day('2024-01-01') },
      // 30 working days, charged to the carry-over from 2024.
      absences: [leave('2025-02-03', '2025-03-14')],
    });
    expect((await balance(2025)).remaining).toBe(30);
    expect(await balance(2026, '2026-01-15')).toMatchObject({
      carriedOver: 30,
      carriedOverRemaining: 30,
      carryOverDeadline: '2026-03-31',
    });
  });

  it('charges leave beyond the entitlement to the next year', async () => {
    const { balance } = setup({
      assignment: { employmentStartDate: day('2025-01-01'), createdAt: day('2025-01-01') },
      // 35 working days: 7 July to 22 August 2025.
      absences: [leave('2025-07-07', '2025-08-22')],
    });
    expect((await balance(2025)).remaining).toBe(-5);
    const next = await balance(2026);
    expect(next).toMatchObject({ carriedOver: -5, forfeited: 0, remaining: 25 });
    expect(LeaveBalanceSchema.safeParse(next).success).toBe(true);
  });

  it('takes leave that started by the deadline fully out of the carry-over', async () => {
    const { balance } = setup({
      assignment: { openingLeaveYear: 2026, openingLeaveDays: 10 },
      absences: [leave('2026-03-30', '2026-04-10')],
    });
    expect(await balance(2026, '2026-04-30')).toMatchObject({
      used: 8,
      carriedOverUsed: 8,
      forfeited: 2,
      remaining: 30,
    });
    // While it runs, the days still ahead are planned and still come out of the carry-over.
    expect(await balance(2026, '2026-04-01')).toMatchObject({
      used: 3,
      planned: 5,
      forfeited: 2,
      available: 30,
    });
  });

  it('splits usage at the as-of date and keeps approved and requested leave apart', async () => {
    const { balance } = setup({
      absences: [
        leave('2026-06-22', '2026-07-10'),
        leave('2026-10-05', '2026-10-09', 'REQUESTED'),
        leave('2026-11-02', '2026-11-06', 'CANCELLED'),
      ],
    });
    expect(await balance(2026, '2026-06-24')).toMatchObject({
      used: 3,
      planned: 12,
      requested: 5,
      remaining: 27,
      available: 10,
    });
  });

  it('uses the university default when terms differ and no policy says how to combine them', async () => {
    const { balance } = setup({
      terms: [
        term({ effectiveTo: day('2026-07-01') }),
        term({ id: 'term-2', effectiveFrom: day('2026-07-01'), workingDays: [1, 2, 3] }),
      ],
    });
    // 181 days at 30 and 184 days at 18 make 23.95, rounded to 24.
    expect((await balance(2026)).entitlement).toBe(24);
  });

  it('starts at the opening balance, and says when nothing is known', async () => {
    const opening = setup({
      assignment: { employmentStartDate: null, openingLeaveYear: 2026, openingLeaveDays: 4 },
    });
    expect(await opening.balance(2026, '2026-01-15')).toMatchObject({
      carriedOver: 4,
      openingBalanceMissing: false,
    });
    const unknown = setup({ assignment: { employmentStartDate: null } });
    expect(await unknown.balance(2027, '2027-01-15')).toMatchObject({
      carriedOver: 30,
      openingBalanceMissing: true,
    });
    expect(await unknown.balance(2026, '2026-01-15')).toMatchObject({ carriedOver: 0 });
  });

  it('carries nothing over from the years before cueq, and says so', async () => {
    const assignment = { employmentStartDate: day('2015-01-01') };
    expect(await setup({ assignment }).balance(2026)).toMatchObject({
      carriedOver: 0,
      forfeited: 0,
      openingBalanceMissing: true,
    });
    // Leave recorded for the year before makes that year known.
    const absences = [leave('2025-07-07', '2025-07-11')];
    expect(await setup({ assignment, absences }).balance(2026, '2026-01-15')).toMatchObject({
      carriedOver: 25,
      openingBalanceMissing: true,
    });
  });

  it('previews what a range costs without counting the same request twice', async () => {
    const { helper } = setup({ absences: [leave('2026-08-03', '2026-08-07', 'REQUESTED')] });
    vi.useFakeTimers();
    vi.setSystemTime(day('2026-06-01'));
    const query = { startDate: '2026-08-03', endDate: '2026-08-07' };
    expect(await helper.preview(user('EMPLOYEE'), query)).toMatchObject({
      days: 5,
      years: [{ year: 2026, days: 5, available: 30, availableAfter: 25 }],
    });
  });

  it('shows another balance only to HR and to the lead of the current unit', async () => {
    const personId = 'cperson000000000000000001';
    const query = { personId, year: '2026' };
    const lead = (organizationUnitId: string) =>
      setup({ actor: { id: 'person-2', organizationUnitId } }).helper;

    await expect(lead('unit-1').balanceFor(user('HR'), query)).resolves.toMatchObject({
      personId,
    });
    await expect(lead('unit-1').balanceFor(user('TEAM_LEAD'), query)).resolves.toMatchObject({
      personId,
    });
    await expect(lead('unit-9').balanceFor(user('TEAM_LEAD'), query)).rejects.toThrow(
      'Only HR and the current approver',
    );
    await expect(lead('unit-1').balanceFor(user('EMPLOYEE'), query)).rejects.toThrow(
      'Only HR and the current approver',
    );
  });

  it('defaults year and as-of date to the Berlin date on New Year just after midnight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T23:30:00.000Z')); // 00:30 on 1 Jan 2027 in Berlin
    const selectAssignment = vi.fn().mockRejectedValue(new Error('stop after defaults'));
    const helper = new LeaveBalanceHelper(
      {} as never,
      { personForUser: vi.fn().mockResolvedValue({ id: 'cperson000000000000000001' }) } as never,
      { selectAssignment } as never,
    );
    await expect(helper.leaveBalance(user('EMPLOYEE'))).rejects.toThrow('stop after defaults');
    expect(selectAssignment.mock.calls[0]?.[3]).toEqual(new Date('2027-01-01T00:00:00.000Z'));
  });
});
