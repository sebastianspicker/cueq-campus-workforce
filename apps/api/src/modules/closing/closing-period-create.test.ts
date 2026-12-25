import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClosingPeriodCreateService } from './closing-period-create.js';

const unitId = 'c000000000000000000000001';

function fixture(existing: unknown) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    organizationUnit: { findUnique: vi.fn().mockResolvedValue({ id: unitId }) },
    closingPeriod: {
      findFirst: vi.fn().mockResolvedValue(existing),
      create: vi.fn(async ({ data }) => ({ id: 'p1', ...data })),
    },
  };
  const audit = { appendAudit: vi.fn() };
  const service = new ClosingPeriodCreateService(
    { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: 'actor' }) } as never,
    audit as never,
  );
  return { service, tx, audit };
}

describe('ClosingPeriodCreateService', () => {
  it('creates an OPEN global period for the month and audits it', async () => {
    const f = fixture(null);
    const created = await f.service.create({} as never, { month: '2026-07' });
    expect(created).toMatchObject({
      organizationUnitId: null,
      periodStart: new Date('2026-07-01T00:00:00.000Z'),
      periodEnd: new Date('2026-07-31T23:59:59.000Z'),
      status: 'OPEN',
    });
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_PERIOD_CREATED', entityId: 'p1' }),
      f.tx,
    );
  });

  it('checks the same unit and the global period for a unit request', async () => {
    const f = fixture({ id: 'other' });
    await expect(
      f.service.create({} as never, { month: '2026-07', organizationUnitId: unitId }),
    ).rejects.toThrow('already exists');
    expect(f.tx.closingPeriod.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ organizationUnitId: unitId }, { organizationUnitId: null }],
        }),
      }),
    );
    expect(f.tx.closingPeriod.create).not.toHaveBeenCalled();
  });

  it('rejects a global request when any period of the month exists', async () => {
    const f = fixture({ id: 'unit-period' });
    await expect(f.service.create({} as never, { month: '2026-07' })).rejects.toThrow(
      'already exists',
    );
    expect(f.tx.closingPeriod.findFirst.mock.calls[0]?.[0].where).toEqual({
      periodStart: new Date('2026-07-01T00:00:00.000Z'),
    });
  });
});

describe('a closing period created after its cut-off', () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ['2026-08-02T10:00:00.000Z', undefined],
    ['2026-08-04T10:00:00.000Z', new Date('2026-08-04T10:00:00.000Z')],
  ])('created at %s has reopenedAt %s, so the job does not lock it at once', async (now, at) => {
    vi.useFakeTimers({ now: new Date(now) });
    const f = fixture(null);
    await f.service.create({} as never, { month: '2026-07' });
    expect(f.tx.closingPeriod.create.mock.calls[0]?.[0].data.reopenedAt).toEqual(at);
  });
});

describe('withdrawing a closing period', () => {
  function withPeriod(period: Record<string, unknown>, exportRuns = 0, corrections = 0) {
    const f = fixture(null);
    const remove = vi.fn();
    Object.assign(f.tx.closingPeriod, {
      findUnique: async () => ({
        id: 'p1',
        organizationUnitId: null,
        periodStart: new Date('2026-03-01T00:00:00.000Z'),
        periodEnd: new Date('2026-03-31T23:59:59.000Z'),
        status: 'OPEN',
        leadApprovedAt: null,
        hrApprovedAt: null,
        ...period,
      }),
      delete: remove,
    });
    Object.assign(f.tx, {
      exportRun: { count: async () => exportRuns },
      workflowInstance: { count: async () => corrections },
    });
    return { ...f, remove };
  }

  it('removes an open period without history and audits it', async () => {
    const f = withPeriod({});
    await f.service.withdraw({} as never, 'p1');
    expect(f.remove).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_PERIOD_WITHDRAWN' }),
      f.tx,
    );
  });

  it.each([
    ['in review', { status: 'REVIEW' }, 0, 0],
    ['with a lead sign-off', { leadApprovedAt: new Date() }, 0, 0],
    ['with an export', {}, 1, 0],
    ['with a correction request', {}, 0, 1],
  ])('keeps a period %s', async (_case, period, exportRuns, corrections) => {
    const f = withPeriod(period, exportRuns, corrections);
    await expect(f.service.withdraw({} as never, 'p1')).rejects.toMatchObject({ status: 409 });
    expect(f.remove).not.toHaveBeenCalled();
  });
});
