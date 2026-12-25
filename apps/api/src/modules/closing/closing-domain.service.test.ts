import { ClosingStatus, Role } from '@cueq/database';
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ClosingDomainService } from './closing-domain.service.js';

describe('closing period list', () => {
  it('applies no date window when from and to are absent, so periods after 2030 stay listed', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new ClosingDomainService(
      {
        closingPeriod: { findMany },
        workflowInstance: { findMany: async () => [] },
        person: { findMany: async () => [] },
      } as never,
      { personForUser: vi.fn().mockResolvedValue({ id: 'hr', organizationUnitId: 'ou' }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await service.listClosingPeriods({ role: Role.HR } as never);
    const where = findMany.mock.calls[0]?.[0]?.where;
    expect(where).not.toHaveProperty('periodStart');
    expect(where).not.toHaveProperty('periodEnd');
  });
});

describe('automatic closing cut-off', () => {
  it('reports the errors of a period it moves into review', async () => {
    const period = {
      id: 'period-1',
      status: ClosingStatus.OPEN,
      periodStart: new Date('2026-03-01T00:00:00.000Z'),
      periodEnd: new Date('2026-03-31T23:59:59.000Z'),
    };
    const tx = {
      $queryRaw: async () => [{ acquired: true }],
      closingPeriod: {
        findUnique: async () => period,
        findUniqueOrThrow: async () => period,
        update: async () => period,
      },
    };
    const prisma = {
      closingPeriod: { findMany: vi.fn().mockResolvedValueOnce([period]).mockResolvedValue([]) },
      $transaction: async (run: (client: unknown) => unknown) => run(tx),
    };
    const checklist = { hasErrors: true, items: [] };
    const reportViolations = vi.fn();
    const service = new ClosingDomainService(
      prisma as never,
      {} as never,
      { appendAudit: async () => undefined } as never,
      { evaluate: async () => checklist, reportViolations } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.runClosingCutoff(new Date('2026-06-01T00:00:00.000Z'))).resolves.toEqual(
      expect.objectContaining({ transitioned: 1 }),
    );
    expect(reportViolations).toHaveBeenCalledWith(period, checklist, tx);
  });
});

describe('automatic closing cut-off with several periods', () => {
  function cutoff(
    periods: Array<{ id: string; reopenedAt?: Date }>,
    failure: (id: string) => Error | undefined = () => undefined,
  ) {
    const rows = periods.map((period) => ({
      status: ClosingStatus.OPEN as ClosingStatus,
      periodStart: new Date('2026-03-01T00:00:00.000Z'),
      periodEnd: new Date('2026-03-31T23:59:59.000Z'),
      reopenedAt: null,
      ...period,
    }));
    const locks: string[] = [];
    const update = vi.fn(async ({ where }: { where: { id: string } }) => {
      rows.find((row) => row.id === where.id)!.status = ClosingStatus.REVIEW;
    });
    const tx = {
      $queryRaw: async (_sql: unknown, key: string) => {
        locks.push(key);
        return [{ acquired: true }];
      },
      closingPeriod: {
        findUnique: async ({ where }: { where: { id: string } }) => {
          const error = failure(where.id);
          if (error) throw error;
          return rows.find((row) => row.id === where.id);
        },
        findUniqueOrThrow: async () => rows[0],
        update,
      },
    };
    const appendAudit = vi.fn();
    const service = new ClosingDomainService(
      {
        closingPeriod: { findMany: vi.fn().mockResolvedValueOnce(rows).mockResolvedValue([]) },
        $transaction: async (run: (client: unknown) => unknown) => run(tx),
      } as never,
      {} as never,
      { appendAudit } as never,
      { evaluate: async () => ({ items: [] }), reportViolations: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const run = () => service.runClosingCutoff(new Date('2026-06-01T00:00:00.000Z'));
    return { run, update, appendAudit, locks };
  }

  const busy = () =>
    new ConflictException({ code: 'EMPLOYMENT_POPULATION_WRITE_IN_PROGRESS', retryable: true });
  const four = [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }, { id: 'u4' }];

  it('goes on past a busy period', async () => {
    const f = cutoff(four, (id) => (id === 'u2' ? busy() : undefined));
    await expect(f.run()).resolves.toMatchObject({ transitioned: 3, busy: 1 });
  });

  it('tries a busy period once more at the end of the run', async () => {
    let attempts = 0;
    const f = cutoff(four, (id) => (id === 'u2' && attempts++ === 0 ? busy() : undefined));
    await expect(f.run()).resolves.toMatchObject({ transitioned: 4, busy: 0 });
  });

  it('goes on past a period that fails', async () => {
    const f = cutoff(four, (id) => (id === 'u1' ? new Error('broken') : undefined));
    await expect(f.run()).resolves.toMatchObject({ transitioned: 3, failed: 1 });
  });

  it('does not fence the employment population for a status change', async () => {
    const f = cutoff([{ id: 'u1' }]);
    await f.run();
    expect(f.locks).not.toContain('cueq:employment-population');
  });

  it('leaves a reopened period open', async () => {
    const f = cutoff([{ id: 'u1', reopenedAt: new Date('2026-04-10T08:55:00.000Z') }]);
    await expect(f.run()).resolves.toMatchObject({ transitioned: 0 });
    expect(f.update).not.toHaveBeenCalled();
  });

  it('records the cut-off as the job, not as a person', async () => {
    const f = cutoff([{ id: 'u1' }]);
    await f.run();
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'system:closing-cutoff', automatic: true }),
      expect.anything(),
    );
  });
});
