import { WORKING_TIME_CATEGORIES as SHOWN_AS_WORK } from '@cueq/contracts';
import { WORKING_TIME_CATEGORIES } from '@cueq/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WeekPlanSchema } from '@cueq/contracts';
import { DashboardWeekService } from './dashboard-week.service.js';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

function term(input: { from?: string; to?: string; hours: number; holidays?: string[] }) {
  return {
    effectiveFrom: input.from ? date(input.from) : null,
    effectiveTo: input.to ? date(input.to) : null,
    weeklyHours: null,
    dailyTargetHours: input.hours,
    workingDays: [1, 2, 3, 4, 5],
    holidayCalendar: { holidayDates: input.holidays ?? [] },
  };
}

function booking(n: number, start: string, end: string | null, category = 'WORK') {
  return {
    id: id(n),
    personId: id(1),
    assignmentId: id(2),
    timeTypeId: id(3),
    timeType: { code: category, category },
    startTime: new Date(start),
    endTime: end ? new Date(end) : null,
    source: 'WEB',
    note: null,
    shiftId: null,
    createdAt: new Date(start),
    updatedAt: new Date(start),
  };
}

function setup(rows: {
  terms?: object[];
  bookings?: ReturnType<typeof booking>[];
  absences?: object[];
  employmentStartDate?: Date;
  accounts?: object;
}) {
  const bookings = rows.bookings ?? [];
  const prisma = {
    employmentTerm: { findMany: async () => rows.terms ?? [term({ hours: 8 })] },
    booking: {
      findMany: async () => bookings,
      findFirst: async () => bookings.find((row) => !row.endTime) ?? null,
    },
    absence: { findMany: async () => rows.absences ?? [] },
    timeAccount: {
      aggregate: async () =>
        rows.accounts ?? { _sum: { balance: null }, _max: { periodEnd: null } },
    },
    timeType: { findFirst: async () => ({ id: id(3) }) },
    workflowInstance: { findMany: async () => [{ entityId: id(20), approverId: id(9) }] },
    person: { findMany: async () => [{ id: id(9), firstName: 'Ada', lastName: 'Lead' }] },
    $transaction: async (queries: Promise<unknown>[]) => Promise.all(queries),
  };
  const assignment = {
    id: id(2),
    employmentStartDate: rows.employmentStartDate ?? null,
    employmentEndDate: null,
  };
  return new DashboardWeekService(
    prisma as never,
    { personForUser: async () => ({ id: id(1) }) } as never,
    { selectAssignment: async () => assignment } as never,
  );
}

describe('own working week', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T10:00:00Z')); // Wednesday, 12:00 in Berlin
  });
  afterEach(() => vi.useRealTimers());

  it('uses the terms of each day when hours change in mid-week', async () => {
    const plan = await setup({
      terms: [
        term({ to: '2026-04-01', hours: 8 }),
        term({ from: '2026-04-01', hours: 4, holidays: ['2026-04-03'] }),
      ],
    }).week({} as never);
    expect(WeekPlanSchema.parse(plan)).toEqual(plan);
    expect(plan.weekNumber).toBe(14);
    expect(plan.days.map((day) => day.targetHours)).toEqual([8, 8, 4, 4, 0, 0, 0]);
    expect(plan.days[4]).toMatchObject({ date: '2026-04-03', holiday: true });
  });

  it('works on the first day of an appointment', async () => {
    const plan = await setup({ employmentStartDate: date('2026-04-01') }).week({} as never);
    expect(plan.days.map((day) => day.employed)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(plan.days[1]?.targetHours).toBe(0);
  });

  it('splits a night shift at Berlin midnight and counts a running booking until now', async () => {
    const plan = await setup({
      bookings: [
        booking(10, '2026-03-30T20:00:00Z', '2026-03-31T04:00:00Z'), // 22:00 to 06:00
        booking(11, '2026-04-01T06:00:00Z', null), // since 08:00
        booking(12, '2026-04-01T06:30:00Z', '2026-04-01T07:00:00Z', 'PAUSE'),
      ],
    }).week({} as never);
    const hours = plan.days.map((day) => day.workedMilliseconds / 3_600_000);
    expect(hours).toEqual([2, 6, 4, 0, 0, 0, 0]);
    expect(plan.days[1]?.bookings.map((row) => row.id)).toEqual([id(10)]);
    expect(plan.running).toMatchObject({ id: id(11), endable: true });
  });

  it('shows a running night shift on the new day too', async () => {
    vi.setSystemTime(new Date('2026-04-01T00:00:00Z')); // 02:00 in Berlin
    const { days } = await setup({
      bookings: [booking(10, '2026-03-31T20:00:00Z', null)],
    }).week({} as never);
    expect(days[1]?.workedMilliseconds).toBe(2 * 3_600_000);
    expect(days[2]?.workedMilliseconds).toBe(2 * 3_600_000);
    expect(days[2]?.bookings).toHaveLength(1);
    expect(days[3]?.bookings).toEqual([]);
  });

  it.each([
    ['no hours', { dailyTargetHours: null }],
    ['no time recording', { recordsTime: false }],
  ])('lets people clock in under terms with %s', async (_name, change) => {
    const { days, clockInTimeTypeId } = await setup({
      terms: [{ ...term({ hours: 8 }), ...change }],
    }).week({} as never);
    expect(days.map((day) => day.targetHours)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(clockInTimeTypeId).toBe(id(3));
  });

  it('does not let a forgotten booking grow and asks for a correction', async () => {
    const plan = await setup({ bookings: [booking(10, '2026-03-30T06:00:00Z', null)] }).week(
      {} as never,
    );
    expect(plan.days[0]?.workedMilliseconds).toBe(0);
    expect(plan.running).toMatchObject({ id: id(10), endable: false });
  });

  it('names who has an open request and prefers an approved absence', async () => {
    const plan = await setup({
      absences: [
        {
          id: id(20),
          type: 'ANNUAL_LEAVE',
          status: 'REQUESTED',
          startDate: date('2026-04-02'),
          endDate: date('2026-04-03'),
        },
        {
          id: id(21),
          type: 'SICK',
          status: 'APPROVED',
          startDate: date('2026-04-03'),
          endDate: date('2026-04-03'),
        },
      ],
    }).week({} as never);
    expect(plan.days[3]).toMatchObject({
      targetHours: 8,
      absence: { id: id(20), status: 'REQUESTED', waitingFor: 'Ada Lead' },
    });
    expect(plan.days[4]).toMatchObject({ targetHours: 0, absence: { id: id(21) } });
  });

  it('adds up all finished accounts for the balance', async () => {
    const plan = await setup({
      accounts: {
        _sum: { balance: 14 },
        _max: { periodEnd: new Date('2026-03-31T23:59:59.000Z') },
      },
    }).week({} as never);
    expect(plan.balance).toEqual({ hours: 14, through: '2026-03-31' });
  });
});

it('shows the same categories as working time that the rules count', () => {
  expect([...SHOWN_AS_WORK].sort()).toEqual([...WORKING_TIME_CATEGORIES].sort());
});
