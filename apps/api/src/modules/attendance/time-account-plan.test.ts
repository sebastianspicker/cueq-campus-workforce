import { describe, expect, it, vi } from 'vitest';
import { TimeAccountService } from './time-account.service.js';

const decimal = (value: number) => ({ toNumber: () => value, toString: () => String(value) });
const period = {
  id: 'period',
  organizationUnitId: null,
  status: 'OPEN',
  periodStart: new Date('2026-03-01T00:00:00.000Z'),
  periodEnd: new Date('2026-03-31T23:59:59.000Z'),
};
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

function appointment(
  id: string,
  over: { role?: string; recordsTime?: boolean; end?: string } = {},
) {
  return {
    id,
    personId: `person-${id}`,
    person: { role: over.role ?? 'EMPLOYEE' },
    employmentStartDate: null,
    employmentEndDate: over.end ? new Date(`${over.end}T00:00:00.000Z`) : null,
    terms: [{ ...term, recordsTime: over.recordsTime ?? true }],
  };
}

function stored(id: string, assignmentId: string, hours: Partial<Record<string, number>> = {}) {
  const value = { target: 176, actual: 0, balance: -176, overtime: 0, ...hours };
  return {
    id,
    personId: `person-${assignmentId}`,
    assignmentId,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    targetHours: decimal(value.target),
    actualHours: decimal(value.actual),
    balance: decimal(value.balance),
    overtimeHours: decimal(value.overtime),
  };
}

type Where = {
  person?: { role: { in: string[] } };
  employmentEndDate?: unknown;
  id?: { in: string[] };
  AND?: Array<{ OR: Array<{ employmentEndDate?: { gte: Date } | null }> }>;
};

/** A fake database that applies the role and end-date filters of the appointment query. */
function world(
  appointments: Array<ReturnType<typeof appointment>>,
  accounts: Array<ReturnType<typeof stored>> = [],
) {
  const createMany = vi.fn(async (_args: { data: Array<{ assignmentId: string }> }) => ({}));
  const create = vi.fn(async (args: { data: { assignmentId: string } }) =>
    createMany({ data: [args.data] }),
  );
  const update = vi.fn(async () => ({}));
  const deleteMany = vi.fn(async (_args: { where: { id: { in: string[] } } }) => ({}));
  const queryRaw = vi.fn(async () => [{ acquired: true }]);
  const tx = {
    $queryRaw: queryRaw,
    closingPeriod: { findUnique: async () => period },
    employmentAssignment: {
      findMany: async ({ where }: { where: Where }) =>
        appointments.filter((entry) => {
          if (where.id) return where.id.in.includes(entry.id);
          if (where.person && !where.person.role.in.includes(entry.person.role)) return false;
          return !entry.employmentEndDate || entry.employmentEndDate >= period.periodStart;
        }),
    },
    booking: { findMany: async () => [] },
    absence: { findMany: async () => [] },
    workflowInstance: { findMany: async () => [] },
    timeAccount: { findMany: async () => accounts, create, createMany, update, deleteMany },
  };
  const appendAudit = vi.fn(async () => undefined);
  const service = new TimeAccountService(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    {} as never,
    {} as never,
    { appendAudit } as never,
    {} as never,
  );
  const created = () =>
    createMany.mock.calls.flatMap(([args]) => args.data.map((row) => row.assignmentId));
  return { service, tx, created, update, deleteMany, queryRaw, appendAudit };
}

describe('whose time accounts are prepared', () => {
  it('follows the appointment, not the application role', async () => {
    const f = world([
      appointment('lead', { role: 'TEAM_LEAD' }),
      appointment('professor', { recordsTime: false }),
    ]);
    await f.service.prepareClosingPeriod('actor', period.id);
    expect(f.created()).toEqual(['lead']);
  });

  it('writes nothing the second time and locks no person', async () => {
    const f = world([appointment('a')], [stored('account-a', 'a')]);
    await f.service.prepareClosingPeriod('actor', period.id);
    expect(f.update).not.toHaveBeenCalled();
    expect(f.created()).toEqual([]);
    // The period lock and the population lock; the period lock keeps writers of this month out.
    expect(f.queryRaw).toHaveBeenCalledTimes(2);
  });

  it('discards prepared accounts that no appointment has any more, but no approved overtime', async () => {
    const f = world(
      [
        appointment('a'),
        appointment('left', { end: '2026-02-28' }),
        appointment('overtime', { end: '2026-02-28' }),
        appointment('exempt', { recordsTime: false }),
      ],
      [
        stored('account-a', 'a'),
        stored('account-left', 'left'),
        stored('account-overtime', 'overtime', { overtime: 3 }),
        stored('account-exempt', 'exempt'),
      ],
    );
    await f.service.prepareClosingPeriod('actor', period.id);
    expect(f.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['account-left', 'account-exempt'] } },
    });
    await expect(f.service.reviewForClosing(f.tx as never, period)).resolves.toMatchObject({
      outsidePlan: expect.arrayContaining([
        expect.objectContaining({ accountId: 'account-overtime' }),
      ]),
    });
  });

  it('hands the export the accounts of the plan and nothing else', async () => {
    const f = world(
      [appointment('a'), appointment('left', { end: '2026-02-28' })],
      [stored('account-a', 'a'), stored('account-left', 'left')],
    );
    await expect(f.service.assertCompleteForClosing(f.tx as never, period)).resolves.toEqual([
      expect.objectContaining({ assignmentId: 'a' }),
    ]);
  });
});
