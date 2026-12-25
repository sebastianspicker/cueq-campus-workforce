import { describe, expect, it, vi } from 'vitest';
import { TimeAccountService } from './time-account.service.js';

const term = {
  organizationUnitId: 'unit',
  effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
  effectiveTo: null,
  weeklyHours: 40,
  dailyTargetHours: 8,
  workingDays: [1, 2, 3, 4, 5],
  holidayCalendar: { holidayDates: [], region: 'DE-NW' },
  recordsTime: true,
};

/** Recorded hours that preparing the month would store. */
async function preparedHours(month: string, shift: [string, string]) {
  const [year = 0, number = 0] = month.split('-').map(Number);
  const period = {
    id: 'period',
    organizationUnitId: null,
    status: 'OPEN',
    periodStart: new Date(Date.UTC(year, number - 1, 1)),
    periodEnd: new Date(Date.UTC(year, number, 0, 23, 59, 59)),
  };
  const createMany = vi.fn(async (_args: { data: Array<{ actualHours: number }> }) => ({}));
  const booking = {
    personId: 'person',
    assignmentId: 'assignment',
    startTime: new Date(shift[0]),
    endTime: new Date(shift[1]),
  };
  const findBookings = vi.fn(async (_args: unknown) => [booking]);
  const tx = {
    $queryRaw: async () => [{ acquired: true }],
    closingPeriod: { findUnique: async () => period },
    employmentAssignment: {
      findMany: async () => [
        {
          id: 'assignment',
          personId: 'person',
          employmentStartDate: null,
          employmentEndDate: null,
          terms: [term],
        },
      ],
    },
    booking: { findMany: findBookings },
    absence: { findMany: async () => [] },
    workflowInstance: { findMany: async () => [] },
    timeAccount: {
      findMany: async () => [],
      createMany,
      create: async ({ data }: { data: { actualHours: number } }) => createMany({ data: [data] }),
    },
  };
  const service = new TimeAccountService(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    {} as never,
    {} as never,
    { appendAudit: async () => undefined } as never,
    {} as never,
  );
  await service.prepareClosingPeriod('actor', period.id);
  return createMany.mock.calls[0]?.[0].data[0]?.actualHours;
}

describe('hours at the edge of a month', () => {
  // 22:00 to 06:00 in Berlin, in summer time and after the clocks went back.
  const spring: [string, string] = ['2027-03-31T20:00:00.000Z', '2027-04-01T04:00:00.000Z'];
  const autumn: [string, string] = ['2027-10-31T21:00:00.000Z', '2027-11-01T05:00:00.000Z'];

  it.each([
    ['2027-03', spring, 2],
    ['2027-04', spring, 6],
    ['2027-10', autumn, 2],
    ['2027-11', autumn, 6],
  ])('splits a night shift at Berlin midnight (%s)', async (month, shift, hours) => {
    await expect(preparedHours(month, shift)).resolves.toBe(hours);
  });

  it.each([
    ['2026-03', 4],
    ['2026-04', 4],
  ])('leaves months before 2027 as they were exported (%s)', async (month, hours) => {
    const shift: [string, string] = ['2026-03-31T20:00:00.000Z', '2026-04-01T04:00:00.000Z'];
    await expect(preparedHours(month, shift)).resolves.toBe(hours);
  });

  it('gives January 2027 no hour that December 2026 already has', async () => {
    const shift: [string, string] = ['2026-12-31T22:00:00.000Z', '2027-01-01T02:00:00.000Z'];
    await expect(preparedHours('2026-12', shift)).resolves.toBe(2);
    await expect(preparedHours('2027-01', shift)).resolves.toBe(2);
  });
});
