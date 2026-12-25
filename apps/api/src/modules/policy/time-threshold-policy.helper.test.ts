import { ConflictException } from '@nestjs/common';
import { ClosingStatus } from '@cueq/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimeThresholdPolicyHelper } from './time-threshold-policy.helper.js';

type SortOrder = Partial<Record<'activeFrom' | 'createdAt' | 'id', 'asc' | 'desc'>>;
type Version = {
  id: string;
  dailyMaxMinutes: number;
  minRestMinutes: number;
  activeFrom: Date;
  activeTo: Date | null;
  createdAt: Date;
};

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** In-memory table; the partial unique index allows one version without an end. */
function setup(stored: Array<Partial<Version>> = [], lockedMonth?: { from: string; to: string }) {
  const versions: Version[] = stored.map((version, index) => ({
    id: `v${index}`,
    dailyMaxMinutes: 600,
    minRestMinutes: 660,
    activeFrom: day('2025-12-20'),
    activeTo: null,
    createdAt: new Date(index),
    ...version,
  }));
  const table = {
    findMany: async ({ orderBy }: { orderBy: SortOrder | SortOrder[] }) => {
      const [first = {}] = [orderBy].flat();
      const key = 'createdAt' in first ? 'createdAt' : 'activeFrom';
      const direction = first[key] === 'desc' ? -1 : 1;
      return versions
        .map((version) => ({ ...version }))
        .sort((a, b) => direction * (a[key].getTime() - b[key].getTime()));
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Version> }) =>
      Object.assign(versions.find((version) => version.id === where.id) as Version, data),
    create: async ({ data }: { data: Omit<Version, 'id' | 'createdAt'> }) => {
      if (data.activeTo === null && versions.some((version) => version.activeTo === null)) {
        throw new Error('time_threshold_policies_one_active_key');
      }
      const created = {
        ...data,
        id: `v${versions.length}`,
        createdAt: new Date(versions.length),
      };
      versions.push(created);
      return created;
    },
  };
  type Where = { status: { in: string[] }; periodEnd: { gte: Date }; periodStart?: { lt: Date } };
  const tx = {
    timeThresholdPolicy: table,
    closingPeriod: {
      findFirst: async ({ where }: { where: Where }) =>
        lockedMonth &&
        where.status.in.includes(ClosingStatus.REVIEW) &&
        day(lockedMonth.to) >= where.periodEnd.gte &&
        (!where.periodStart || day(lockedMonth.from) < where.periodStart.lt)
          ? { id: 'period', periodStart: day(lockedMonth.from) }
          : null,
    },
    $queryRaw: async () => [{ acquired: true }],
  };
  const prisma = { ...tx, $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
  const appendAudit = vi.fn();
  const helper = new TimeThresholdPolicyHelper(prisma as never, { appendAudit } as never);
  const dailyMaxOn = async (date: string) =>
    (await helper.getThresholdsAt(day(date))).dailyMaxMinutes;
  return { helper, appendAudit, dailyMaxOn };
}

const longDay = {
  dailyMaxMinutes: 720,
  minRestMinutes: 660,
  exceptionBasis: 'Dienstvereinbarung 12/2025',
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-01-05T10:00:00.000Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('thresholds by date', () => {
  it('judges December by the limits that applied before the January change', async () => {
    const { helper, dailyMaxOn } = setup([{}]);

    await helper.upsertThresholds(longDay, 'hr');

    // December began before the migration stamped its version, so that version still applies.
    expect(await dailyMaxOn('2025-12-01')).toBe(600);
    expect(await dailyMaxOn('2026-01-01')).toBe(720);
    expect((await helper.getOverview()).dailyMaxMinutes).toBe(720);
  });

  it('keeps the baseline for earlier months when the table was empty', async () => {
    const { helper, dailyMaxOn } = setup();
    expect(await dailyMaxOn('2025-12-01')).toBe(600);

    await helper.upsertThresholds(longDay, 'hr');

    expect(await dailyMaxOn('2025-12-01')).toBe(600);
    expect(await dailyMaxOn('2026-01-01')).toBe(720);
  });

  it('keeps the old limits before a start in the month of the migration', async () => {
    const { helper, dailyMaxOn } = setup([{ activeFrom: new Date('2026-01-03T08:00:00.000Z') }]);

    await helper.upsertThresholds(longDay, 'hr');

    expect(await dailyMaxOn('2025-11-01')).toBe(600);
    expect(await dailyMaxOn('2026-01-01')).toBe(720);
    expect(await dailyMaxOn('2026-02-01')).toBe(720);
  });

  it('applies a planned version from its month on and keeps later plans', async () => {
    const { helper, dailyMaxOn } = setup([{}]);

    await helper.upsertThresholds({ ...longDay, effectiveFrom: '2026-04' }, 'hr');
    expect((await helper.getOverview()).dailyMaxMinutes).toBe(600);

    await helper.upsertThresholds(
      { dailyMaxMinutes: 540, minRestMinutes: 660, effectiveFrom: '2026-02' },
      'hr',
    );
    expect(await dailyMaxOn('2026-01-01')).toBe(600);
    expect(await dailyMaxOn('2026-03-01')).toBe(540);
    expect(await dailyMaxOn('2026-04-01')).toBe(720);

    await helper.upsertThresholds(
      { dailyMaxMinutes: 500, minRestMinutes: 660, effectiveFrom: '2026-04' },
      'hr',
    );
    expect(await dailyMaxOn('2026-04-01')).toBe(500);
  });
});

it('refuses a change that was based on outdated limits and lists what applies', async () => {
  const { helper } = setup([{}]);
  const before = await helper.getOverview();
  const after = await helper.upsertThresholds(
    { ...longDay, effectiveFrom: '2026-04', expectedVersionId: before.latestVersionId },
    'hr',
  );
  expect(after.versions.map((version) => version.dailyMaxMinutes)).toEqual([720, 600]);

  const outdated = helper.upsertThresholds(
    { ...longDay, dailyMaxMinutes: 660, expectedVersionId: before.latestVersionId },
    'hr',
  );
  await expect(outdated).rejects.toMatchObject({ response: { code: 'TIME_THRESHOLDS_CHANGED' } });
});

it('refuses a start in or before a locked month and accepts the month after it', async () => {
  const { helper, appendAudit } = setup([{}], { from: '2026-01-01', to: '2026-01-31' });

  const error = await helper.upsertThresholds(longDay, 'hr').catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ConflictException);
  expect((error as ConflictException).getResponse()).toMatchObject({
    code: 'TIME_THRESHOLD_MONTH_LOCKED',
  });
  expect(appendAudit).not.toHaveBeenCalled();

  await helper.upsertThresholds({ ...longDay, effectiveFrom: '2026-02' }, 'hr');
  expect(appendAudit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'TIME_THRESHOLD_POLICY_UPDATED',
      reason: 'Dienstvereinbarung 12/2025',
      before: [expect.objectContaining({ id: 'v0', activeTo: null })],
      after: expect.objectContaining({ activeFrom: '2026-02-01T00:00:00.000Z' }),
    }),
    expect.anything(),
  );
});
