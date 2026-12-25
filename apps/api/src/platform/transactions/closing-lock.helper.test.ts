import { describe, expect, it } from 'vitest';
import type { Prisma } from '@cueq/database';
import { ClosingLockHelper } from './closing-lock.helper.js';

function fakeTx(acquired: boolean) {
  const sql: string[] = [];
  const tx = {
    closingPeriod: {
      findMany: async ({ where }: Prisma.ClosingPeriodFindManyArgs) =>
        where?.status
          ? []
          : [
              {
                id: 'period-open',
                organizationUnitId: null,
                periodStart: new Date('2026-11-01T00:00:00Z'),
                periodEnd: new Date('2026-11-30T23:59:59Z'),
              },
            ],
      findFirst: async () => null,
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      sql.push(strings.join('?'));
      return [{ acquired }];
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, sql };
}

const helper = new ClosingLockHelper({} as never, {} as never);
const range = {
  organizationUnitId: null,
  from: new Date('2026-11-02T07:00:00Z'),
  to: new Date('2026-11-02T15:00:00Z'),
};

describe('closing-period write barrier for ordinary writers', () => {
  it('takes the shared lock so concurrent writers in an OPEN period do not conflict', async () => {
    const { tx, sql } = fakeTx(true);
    await helper.assertClosingPeriodUnlockedForRangeInTransaction(range, tx);
    await helper.assertClosingPeriodsUnlockedForRangesInTransaction(
      [{ ...range, actorId: 'a', attemptedAction: 'X', entityType: 'Booking', entityId: 'b' }],
      tx,
    );
    expect(sql).toHaveLength(2);
    for (const statement of sql) expect(statement).toContain('pg_try_advisory_xact_lock_shared');
  });

  it('fails fast with a retryable 409 while a closing transition holds the exclusive lock', async () => {
    const { tx } = fakeTx(false);
    await expect(
      helper.assertClosingPeriodUnlockedForRangeInTransaction(range, tx),
    ).rejects.toMatchObject({
      response: { code: 'CLOSING_PERIOD_WRITE_IN_PROGRESS', retryable: true },
    });
  });

  it('names the locked period of each range and locks only periods that overlap one', async () => {
    const period = (id: string, organizationUnitId: string | null, month: string) => ({
      id,
      organizationUnitId,
      periodStart: new Date(`2026-${month}-01T00:00:00Z`),
      periodEnd: new Date(`2026-${month}-28T23:59:59Z`),
    });
    const locked = period('unit-a-february', 'unit-a', '02');
    const all = [
      locked,
      period('unit-a-march', 'unit-a', '03'),
      period('unit-b-march', 'unit-b', '03'),
    ];
    const locks: unknown[] = [];
    const tx = {
      closingPeriod: {
        findMany: async ({ where }: Prisma.ClosingPeriodFindManyArgs) =>
          where?.status ? [locked] : all,
      },
      $queryRaw: async (_sql: TemplateStringsArray, key: string) => {
        locks.push(key);
        return [{ acquired: true }];
      },
    } as unknown as Prisma.TransactionClient;
    const at = (organizationUnitId: string, day: string) => ({
      organizationUnitId,
      from: new Date(`2026-${day}T07:00:00Z`),
      to: new Date(`2026-${day}T15:00:00Z`),
    });
    const blocked = at('unit-a', '02-10');
    const open = at('unit-a', '03-10');
    const otherUnit = at('unit-b', '02-10');

    const result = await helper.lockedClosingPeriodsForRangesInTransaction(
      [blocked, open, otherUnit],
      tx,
    );

    expect([...result]).toEqual([[blocked, locked]]);
    expect(locks).toEqual([
      'cueq:closing-period-write:unit-a-february',
      'cueq:closing-period-write:unit-a-march',
    ]);
  });
});

describe('leave that HR approves while the month is in its first review', () => {
  // Applies the part of the query that tells the locked states apart.
  type Where = { status?: unknown; lockSource?: unknown; AND?: Where; OR?: Where[] };
  const fits = (value: unknown, wanted: unknown) =>
    wanted === undefined ||
    (Object(wanted) === wanted
      ? (wanted as { in: unknown[] }).in.includes(value)
      : value === wanted);
  const matches = (period: Record<string, unknown>, where: Where): boolean =>
    fits(period.status, where.status) &&
    fits(period.lockSource, where.lockSource) &&
    (!where.AND || matches(period, where.AND)) &&
    (!where.OR || where.OR.some((part) => 'organizationUnitId' in part || matches(period, part)));

  it.each([
    ['REVIEW', 'AUTO_CUTOFF', true],
    ['REVIEW', 'MANUAL_REVIEW_START', true],
    ['REVIEW', 'HR_CORRECTION', false],
    ['REVIEW', null, false],
    ['CLOSED', 'AUTO_CUTOFF', false],
    ['EXPORTED', 'AUTO_CUTOFF', false],
  ])('%s, locked by %s: %s', async (status, lockSource, allowed) => {
    const period = { id: 'p', status, lockSource, periodStart: range.from, periodEnd: range.to };
    const tx = {
      closingPeriod: {
        findMany: async () => [],
        findFirst: async ({ where }: { where: Where }) => (matches(period, where) ? period : null),
      },
    } as never;
    const unit = { ...range, organizationUnitId: 'unit-a' };
    const attempt = (allowFirstReview: boolean) =>
      helper.assertClosingPeriodUnlockedForRangeInTransaction({ ...unit, allowFirstReview }, tx);
    await expect(attempt(false)).rejects.toThrow('locked closing period');
    if (allowed) await expect(attempt(true)).resolves.toBeUndefined();
    else await expect(attempt(true)).rejects.toThrow('locked closing period');
  });
});

describe('months that begin at Berlin midnight', () => {
  const april = {
    id: 'april',
    organizationUnitId: null,
    periodStart: new Date('2027-04-01T00:00:00Z'),
    periodEnd: new Date('2027-04-30T23:59:59Z'),
  };
  // The database applies the two date bounds of the query.
  const tx = {
    closingPeriod: {
      findMany: async ({ where }: Prisma.ClosingPeriodFindManyArgs) => {
        const to = (where?.periodStart as { lte: Date }).lte;
        const from = (where?.periodEnd as { gte: Date }).gte;
        return april.periodStart <= to && april.periodEnd >= from ? [april] : [];
      },
    },
    $queryRaw: async () => [{ acquired: true }],
  } as unknown as Prisma.TransactionClient;

  it.each([
    ['00:30 on 1 April belongs to April', '2027-03-31T22:30:00Z', true],
    ['23:30 on 31 March does not', '2027-03-31T21:30:00Z', false],
    ['00:30 on 1 May does not either', '2027-04-30T22:30:00Z', false],
  ])('%s', async (_name, instant, locked) => {
    const found = await helper.lockedClosingPeriodsForRangesInTransaction(
      [{ organizationUnitId: null, from: new Date(instant), to: new Date(instant) }],
      tx,
    );
    expect(found.size).toBe(locked ? 1 : 0);
  });
});
