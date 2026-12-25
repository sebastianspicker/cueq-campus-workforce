import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { TimeAccountService } from './time-account.service.js';

const decimal = (value: number) => ({ toNumber: () => value });
const period = {
  id: 'c00000000000000000000001',
  organizationUnitId: 'c00000000000000000000002',
  periodStart: new Date('2026-03-02T00:00:00.000Z'),
  periodEnd: new Date('2026-03-03T23:59:59.000Z'),
  status: 'OPEN',
};
const account = {
  id: 'c00000000000000000000003',
  personId: 'c00000000000000000000004',
  assignmentId: 'c00000000000000000000005',
  periodStart: period.periodStart,
  periodEnd: period.periodEnd,
  targetHours: decimal(16),
  actualHours: decimal(4),
  balance: decimal(-12),
  overtimeHours: decimal(2),
  createdAt: new Date('2026-03-04T00:00:00.000Z'),
  updatedAt: new Date('2026-03-04T00:00:00.000Z'),
};
const term = {
  id: 'term',
  organizationUnitId: period.organizationUnitId,
  effectiveFrom: new Date('2026-03-01T00:00:00.000Z'),
  effectiveTo: new Date('2026-04-01T00:00:00.000Z'),
  weeklyHours: 40,
  dailyTargetHours: 8,
  workingDays: [1, 2, 3, 4, 5],
  holidayCalendar: { holidayDates: [] },
};

function serviceWith(tx: Record<string, unknown>) {
  const prisma = {
    ...tx,
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  };
  const people = { personForUser: vi.fn(async () => ({ id: 'actor' })) };
  const assignments = {
    selectAssignment: vi.fn(),
    resolveInterval: vi.fn(async () => ({ organizationUnitId: period.organizationUnitId })),
  };
  const audit = { appendAudit: vi.fn(async () => undefined) };
  const closingLocks = {
    assertClosingPeriodsUnlockedForRangesInTransaction: vi.fn(async () => undefined),
  };
  return {
    service: new TimeAccountService(
      prisma as never,
      people as never,
      assignments as never,
      audit as never,
      closingLocks as never,
    ),
    assignments,
    audit,
    closingLocks,
  };
}

describe('appointment time-account lifecycle', () => {
  it('rejects cross-person reads before resolving the requested appointment', async () => {
    const fixture = serviceWith({});

    await expect(
      fixture.service.listMine({ role: Role.EMPLOYEE } as never, {
        personId: account.personId,
        assignmentId: account.assignmentId,
        limit: 20,
      }),
    ).rejects.toThrow("Only HR/Admin can read another person's time accounts.");
    expect(fixture.assignments.selectAssignment).not.toHaveBeenCalled();
  });

  it('creates separate accounts at a configured term boundary', async () => {
    const firstTerm = { ...term, effectiveTo: new Date('2026-03-03T00:00:00.000Z') };
    const secondTerm = {
      ...term,
      id: 'term-two',
      effectiveFrom: firstTerm.effectiveTo,
      effectiveTo: new Date('2026-04-01T00:00:00.000Z'),
    };
    const createMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: { findUnique: vi.fn(async () => period) },
      employmentAssignment: {
        findMany: vi.fn(async () => [
          {
            id: account.assignmentId,
            personId: account.personId,
            employmentStartDate: null,
            employmentEndDate: null,
            terms: [firstTerm, secondTerm],
          },
        ]),
      },
      booking: { findMany: vi.fn(async () => []) },
      absence: { findMany: vi.fn(async () => []) },
      timeAccount: { findMany: vi.fn(async () => []), update: vi.fn(), createMany },
      workflowInstance: { findMany: vi.fn(async () => []) },
    };
    const fixture = serviceWith(tx);

    await expect(fixture.service.prepareClosingPeriod('actor', period.id)).resolves.toEqual({
      closingPeriodId: period.id,
      created: 2,
      existing: 0,
      discarded: 0,
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          periodStart: period.periodStart,
          periodEnd: firstTerm.effectiveTo,
          targetHours: 8,
        }),
        expect.objectContaining({
          periodStart: firstTerm.effectiveTo,
          periodEnd: period.periodEnd,
          targetHours: 8,
        }),
      ],
    });
  });

  it.each(['OPEN', 'REVIEW'])(
    'recalculates an existing compatible account in %s, keeping approved overtime',
    async (status) => {
      const update = vi.fn(async ({ data }: { data: Record<string, number> }) => ({
        ...account,
        ...data,
      }));
      const tx = {
        $queryRaw: vi.fn(async () => [{ acquired: true }]),
        closingPeriod: { findUnique: vi.fn(async () => ({ ...period, status })) },
        employmentAssignment: {
          findMany: vi.fn(async () => [
            {
              id: account.assignmentId,
              personId: account.personId,
              employmentStartDate: null,
              employmentEndDate: null,
              terms: [term],
            },
          ]),
        },
        booking: {
          findMany: vi.fn(async () => [
            {
              personId: account.personId,
              assignmentId: account.assignmentId,
              startTime: new Date('2026-03-02T08:00:00.000Z'),
              endTime: new Date('2026-03-02T13:00:00.000Z'),
            },
          ]),
        },
        absence: { findMany: vi.fn(async () => []) },
        timeAccount: { findMany: vi.fn(async () => [account]), update, create: vi.fn() },
        workflowInstance: { findMany: vi.fn(async () => []) },
      };
      const fixture = serviceWith(tx);
      await expect(fixture.service.prepareClosingPeriod('actor', period.id)).resolves.toEqual({
        closingPeriodId: period.id,
        created: 0,
        existing: 1,
        discarded: 0,
      });
      expect(update).toHaveBeenCalledWith({
        where: { id: account.id },
        data: { targetHours: 16, actualHours: 5, balance: -11 },
      });
      expect(fixture.audit.appendAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'TIME_ACCOUNTS_PREPARED' }),
        tx,
      );
    },
  );

  it('loads bookings and absences once for many appointments and credits approved absences', async () => {
    const appointments = Array.from({ length: 3 }, (_, index) => ({
      id: `assignment-${index}`,
      personId: `person-${index}`,
      employmentStartDate: null,
      employmentEndDate: null,
      terms: [term],
    }));
    const createMany = vi.fn(async () => ({ count: 1 }));
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: { findUnique: vi.fn(async () => period) },
      employmentAssignment: { findMany: vi.fn(async () => appointments) },
      booking: {
        findMany: vi.fn(async () => [
          {
            personId: 'person-1',
            assignmentId: 'assignment-1',
            startTime: new Date('2026-03-03T08:00:00.000Z'),
            endTime: new Date('2026-03-03T16:00:00.000Z'),
          },
        ]),
      },
      absence: {
        findMany: vi.fn(async () => [
          {
            personId: 'person-1',
            assignmentId: 'assignment-1',
            startDate: new Date('2026-03-02T00:00:00.000Z'),
            endDate: new Date('2026-03-02T00:00:00.000Z'),
          },
        ]),
      },
      timeAccount: { findMany: vi.fn(async () => []), update: vi.fn(), createMany },
      workflowInstance: { findMany: vi.fn(async () => []) },
    };
    const fixture = serviceWith(tx);

    await expect(fixture.service.prepareClosingPeriod('actor', period.id)).resolves.toMatchObject({
      created: 3,
    });
    expect(tx.booking.findMany).toHaveBeenCalledTimes(1);
    expect(tx.absence.findMany).toHaveBeenCalledTimes(1);
    expect(tx.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assignmentId: { in: ['assignment-0', 'assignment-1', 'assignment-2'] },
        }),
      }),
    );
    // One vacation day plus one fully worked day balances; the others owe both days.
    expect(createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          assignmentId: 'assignment-1',
          targetHours: 8,
          actualHours: 8,
          balance: 0,
        }),
        expect.objectContaining({
          assignmentId: 'assignment-0',
          targetHours: 16,
          balance: -16,
        }),
      ]),
    });
  });

  it('names every appointment that cannot be planned instead of stopping at the first', async () => {
    const broken = (id: string, changes: object) => ({
      id,
      personId: `person-of-${id}`,
      employmentStartDate: null,
      employmentEndDate: null,
      terms: [{ ...term, ...changes }],
    });
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      employmentAssignment: {
        findMany: vi.fn(async () => [
          broken('gap', { effectiveFrom: new Date('2026-03-03T00:00:00.000Z') }),
          broken('no-schedule', { workingDays: [] }),
        ]),
      },
      booking: { findMany: vi.fn(async () => []) },
      absence: { findMany: vi.fn(async () => []) },
      timeAccount: { findMany: vi.fn(async () => []) },
    };
    const fixture = serviceWith(tx);
    await expect(fixture.service.listMissingForClosing(tx as never, period)).resolves.toMatchObject(
      [
        { assignmentId: 'gap', reason: 'TIME_ACCOUNT_RECONCILIATION_REQUIRED' },
        { assignmentId: 'no-schedule', reason: 'TIME_ACCOUNT_SCHEDULE_REQUIRED' },
      ],
    );
    await expect(
      fixture.service.assertCompleteForClosing(tx as never, period),
    ).rejects.toMatchObject({
      status: 409,
      response: { appointments: [{ assignmentId: 'gap' }, { assignmentId: 'no-schedule' }] },
    });
    // Reading must not block anyone: the deciding callers take the locks.
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('distinguishes missing, outdated and incompatible accounts without changing the count', async () => {
    const matching = { ...account, actualHours: decimal(0), balance: decimal(-16) };
    const incompatible = { ...matching, periodStart: new Date('2026-03-03T00:00:00.000Z') };
    const closingTx = (accounts: unknown[]) => ({
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      employmentAssignment: {
        findMany: vi.fn(async () => [
          {
            id: account.assignmentId,
            personId: account.personId,
            employmentStartDate: null,
            employmentEndDate: null,
            terms: [term],
          },
        ]),
      },
      booking: { findMany: vi.fn(async () => []) },
      absence: { findMany: vi.fn(async () => []) },
      timeAccount: { findMany: vi.fn(async () => accounts) },
    });
    const segment = {
      personId: account.personId,
      assignmentId: account.assignmentId,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
    };
    const fixture = serviceWith({});
    const cases = [
      { accounts: [matching], expected: [] },
      { accounts: [], expected: [{ ...segment, reason: 'NO_ACCOUNT' }] },
      { accounts: [account], expected: [{ ...segment, reason: 'OUTDATED_ACCOUNT' }] },
      {
        accounts: [incompatible],
        expected: [
          { ...segment, reason: 'NO_ACCOUNT' },
          {
            ...segment,
            periodStart: incompatible.periodStart,
            reason: 'INCOMPATIBLE_ACCOUNT',
          },
        ],
      },
    ];

    for (const { accounts, expected } of cases) {
      const tx = closingTx(accounts);
      await expect(fixture.service.listMissingForClosing(tx as never, period)).resolves.toEqual(
        expected,
      );
      await expect(fixture.service.countMissingForClosing(tx as never, period)).resolves.toBe(
        expected.length,
      );
    }
  });

  it('splits contiguously, preserves aggregate values, and retains the workflow target row', async () => {
    const first = {
      ...account,
      periodEnd: new Date('2026-03-03T00:00:00.000Z'),
      targetHours: decimal(8),
      actualHours: decimal(3),
      balance: decimal(-5),
      overtimeHours: decimal(1),
    };
    const second = {
      ...account,
      id: 'c00000000000000000000006',
      periodStart: first.periodEnd,
      targetHours: decimal(8),
      actualHours: decimal(1),
      balance: decimal(-7),
      overtimeHours: decimal(1),
    };
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      timeAccount: {
        findUnique: vi.fn(async () => account),
        findUniqueOrThrow: vi.fn(async () => account),
        findMany: vi.fn(async () => []),
        update: vi.fn(async () => first),
        create: vi.fn(async () => second),
      },
      employmentTerm: {
        findMany: vi.fn(async () => [{ organizationUnitId: period.organizationUnitId }]),
      },
      workflowInstance: { findMany: vi.fn(async () => []) },
    };
    const fixture = serviceWith(tx);
    const result = await fixture.service.split({ role: Role.HR } as never, account.id, {
      expectedUpdatedAt: account.updatedAt.toISOString(),
      reason: 'Split at the configured appointment boundary.',
      segments: [
        {
          periodStart: account.periodStart.toISOString(),
          periodEnd: first.periodEnd.toISOString(),
          targetHours: 8,
          actualHours: 3,
          balance: -5,
          overtimeHours: 1,
        },
        {
          periodStart: first.periodEnd.toISOString(),
          periodEnd: account.periodEnd.toISOString(),
          targetHours: 8,
          actualHours: 1,
          balance: -7,
          overtimeHours: 1,
        },
      ],
    });
    expect(result.map((row) => row.id)).toEqual([account.id, second.id]);
    expect(tx.timeAccount.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: account.id } }),
    );
    expect(fixture.assignments.resolveInterval).toHaveBeenCalledTimes(2);
  });

  it('rejects a split that changes stored account totals', async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      timeAccount: {
        findUnique: vi.fn(async () => account),
        findUniqueOrThrow: vi.fn(async () => account),
      },
      employmentTerm: {
        findMany: vi.fn(async () => [{ organizationUnitId: period.organizationUnitId }]),
      },
      workflowInstance: { findMany: vi.fn(async () => []) },
    };
    const fixture = serviceWith(tx);
    await expect(
      fixture.service.split({ role: Role.ADMIN } as never, account.id, {
        expectedUpdatedAt: account.updatedAt.toISOString(),
        reason: 'Attempt an invalid aggregate replacement.',
        segments: [
          {
            periodStart: account.periodStart.toISOString(),
            periodEnd: '2026-03-03T00:00:00.000Z',
            targetHours: 8,
            actualHours: 2,
            balance: -6,
            overtimeHours: 1,
          },
          {
            periodStart: '2026-03-03T00:00:00.000Z',
            periodEnd: account.periodEnd.toISOString(),
            targetHours: 8,
            actualHours: 1,
            balance: -7,
            overtimeHours: 1,
          },
        ],
      }),
    ).rejects.toThrow('preserve target, actual, balance and approved overtime totals');
  });

  it('brings in overtime approved before the account existed, into one segment only', async () => {
    const firstTerm = { ...term, effectiveTo: new Date('2026-03-03T00:00:00.000Z') };
    const secondTerm = { ...term, id: 'term-two', effectiveFrom: firstTerm.effectiveTo };
    const createMany = vi.fn(async (_args: { data: Array<{ overtimeHours: number }> }) => ({}));
    const approved = (periodEnd: string, overtimeHours: number) => ({
      entityId: account.assignmentId,
      requestPayload: {
        personId: 'c00000000000000000000001',
        periodStart: '2026-03-01T00:00:00.000Z',
        periodEnd,
        overtimeHours,
        reason: 'Exam supervision ran late',
      },
    });
    const tx = {
      $queryRaw: vi.fn(async () => [{ acquired: true }]),
      closingPeriod: { findUnique: vi.fn(async () => period) },
      employmentAssignment: {
        findMany: vi.fn(async () => [
          {
            id: account.assignmentId,
            personId: account.personId,
            employmentStartDate: null,
            employmentEndDate: null,
            terms: [firstTerm, secondTerm],
          },
        ]),
      },
      booking: { findMany: vi.fn(async () => []) },
      absence: { findMany: vi.fn(async () => []) },
      timeAccount: { findMany: vi.fn(async () => []), update: vi.fn(), createMany },
      workflowInstance: {
        findMany: vi.fn(async () => [
          approved('2026-03-03T00:00:00.000Z', 2),
          approved(period.periodEnd.toISOString(), 5),
          approved('2026-04-30T23:59:59.000Z', 7),
        ]),
      },
    };

    await serviceWith(tx).service.prepareClosingPeriod('actor', period.id);

    expect(
      createMany.mock.calls.flatMap(([args]) => args.data.map((row) => row.overtimeHours)),
    ).toEqual([2, 5]);
  });
});

describe('discarding a prepared account', () => {
  const discard = (tx: Record<string, unknown>, role: Role = Role.HR) => {
    const fixture = serviceWith(tx);
    return {
      fixture,
      result: fixture.service.discard({ role } as never, account.id, {
        reason: 'Appointment ends in February',
      }),
    };
  };
  /** An undecided request, filed against the appointment as the application does. */
  const waiting = (periodEnd: Date | string) => ({
    entityId: account.assignmentId,
    requestPayload: {
      personId: account.personId,
      periodStart: account.periodStart.toISOString(),
      periodEnd: new Date(periodEnd).toISOString(),
      overtimeHours: 3,
      reason: 'Inventur im Lager',
    },
  });
  const world = (overtime: number, open: unknown[] = []) => ({
    $queryRaw: vi.fn(async () => [{ acquired: true }]),
    employmentTerm: { findMany: vi.fn(async () => [term]) },
    workflowInstance: { findMany: vi.fn(async () => open) },
    timeAccount: {
      findUnique: vi.fn(async () => ({ ...account, overtimeHours: decimal(overtime) })),
      delete: vi.fn(async () => account),
    },
  });

  it('removes it from an unlocked month and audits what it held', async () => {
    const tx = world(0);
    const { fixture, result } = discard(tx);
    await expect(result).resolves.toMatchObject({ id: account.id });
    expect(
      fixture.closingLocks.assertClosingPeriodsUnlockedForRangesInTransaction,
    ).toHaveBeenCalled();
    expect(tx.timeAccount.delete).toHaveBeenCalledWith({ where: { id: account.id } });
    expect(fixture.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'TIME_ACCOUNT_DISCARDED',
        before: expect.objectContaining({ actualHours: 4 }),
        reason: 'Appointment ends in February',
      }),
      tx,
    );
  });

  it('keeps approved and requested overtime', async () => {
    const midnightAfter = new Date(account.periodEnd.getTime() + 1000);
    for (const tx of [
      world(2),
      world(0, [{ entityId: account.id, requestPayload: null }]),
      world(0, [waiting(account.periodEnd)]),
      world(0, [waiting(midnightAfter)]),
    ]) {
      await expect(discard(tx).result).rejects.toMatchObject({
        response: { code: 'TIME_ACCOUNT_HAS_OVERTIME' },
      });
      expect(tx.timeAccount.delete).not.toHaveBeenCalled();
    }
    // A request for a later month does not hold this account.
    const later = new Date(account.periodEnd.getTime() + 20 * 86_400_000);
    await expect(discard(world(0, [waiting(later)])).result).resolves.toMatchObject({
      id: account.id,
    });
    await expect(discard(world(0), Role.TEAM_LEAD).result).rejects.toMatchObject({ status: 403 });
  });
});
