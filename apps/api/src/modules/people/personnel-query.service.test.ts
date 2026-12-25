import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { PersonnelQueryService } from './personnel-query.service.js';
import { PersonnelReconciliationController } from './personnel-reconciliation.controller.js';

const ids = {
  actor: 'c00000000000000000000301',
  allowed: 'c00000000000000000000302',
  hidden: 'c00000000000000000000303',
};

describe('personnel list scoping', () => {
  it('applies explicit personnel scope before directory pagination', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        id: ids.allowed,
        firstName: 'Ada',
        lastName: 'Lovelace',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
    const service = new PersonnelQueryService(
      { $queryRaw: queryRaw } as unknown as PrismaService,
      {} as never,
    );

    const result = await service.directory(ids.actor, { search: 'Ada', limit: 2 });

    expect(result.items.map((item) => item.id)).toEqual([ids.allowed]);
    const query = queryRaw.mock.calls[0]?.[0] as { sql?: string; values?: unknown[] };
    expect(query.sql).toContain('capability_grants');
    expect(query.sql).toContain('staff."employmentEndDate" >=');
    expect(query.sql).toContain('ORDER BY p."createdAt", p.id LIMIT');
    expect(query.values).toContain(ids.actor);
    expect(query.values).toContain('%Ada%');
  });

  it('loads change rows only from capability-filtered identifiers', async () => {
    const queryRaw = vi.fn().mockResolvedValue([{ id: ids.allowed }]);
    const findMany = vi.fn().mockResolvedValue([
      {
        id: ids.allowed,
        personId: ids.allowed,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
    const service = new PersonnelQueryService(
      {
        $queryRaw: queryRaw,
        profileChangeRequest: { findMany },
        person: { findMany: vi.fn().mockResolvedValue([]) },
        auditEntry: { findMany: vi.fn().mockResolvedValue([]) },
      } as unknown as PrismaService,
      { appendAuditMany: vi.fn() } as never,
    );

    const result = await service.changes(ids.actor, { limit: 10 });

    expect(result.items.map((item) => item.id)).toEqual([ids.allowed]);
    expect(findMany).toHaveBeenCalledWith({
      where: { id: { in: [ids.allowed] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const query = queryRaw.mock.calls[0]?.[0] as { values?: unknown[] };
    expect(query.values).toContain('profile.approve');
    expect(query.values).toContain('profile.request');
  });

  it('does not call source-list storage when global reconciliation access is denied', async () => {
    const sources = vi.fn();
    const controller = new PersonnelReconciliationController(
      { personForUser: vi.fn().mockResolvedValue({ id: ids.actor }) } as never,
      { sources } as never,
      {
        assertGlobal: vi.fn().mockRejectedValue(new ForbiddenException('explicit grant required')),
      } as never,
    );

    await expect(
      controller.list(
        { subject: ids.actor, email: 'actor@example.test', role: 'HR', claims: {} } as never,
        {},
      ),
    ).rejects.toThrow('explicit grant required');
    expect(sources).not.toHaveBeenCalled();
  });
});

describe('reading another personnel record', () => {
  function setup(alreadyLogged: string[] = []) {
    const prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: ids.allowed }]),
      person: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: ids.allowed }) },
      personnelField: { findMany: vi.fn().mockResolvedValue([]) },
      auditEntry: {
        findMany: vi.fn().mockResolvedValue(alreadyLogged.map((entityId) => ({ entityId }))),
      },
    };
    const audit = { appendAuditMany: vi.fn() };
    return {
      prisma,
      audit,
      service: new PersonnelQueryService(prisma as unknown as PrismaService, audit as never),
    };
  }

  it('records who read which part of whose file', async () => {
    const { audit, service } = setup();

    await service.profile(ids.actor, ids.allowed);

    expect(audit.appendAuditMany).toHaveBeenCalledWith([
      {
        actorId: ids.actor,
        action: 'PERSONNEL_RECORD_READ',
        entityType: 'PersonnelRecord',
        entityId: ids.allowed,
        after: { part: 'profile' },
      },
    ]);
  });

  it('does not record a read of the own file or a repeat within 15 minutes', async () => {
    const own = setup();
    await own.service.profile(ids.allowed, ids.allowed);
    expect(own.audit.appendAuditMany).not.toHaveBeenCalled();

    const repeated = setup([ids.allowed]);
    await repeated.service.profile(ids.actor, ids.allowed);
    expect(repeated.audit.appendAuditMany).toHaveBeenCalledWith([]);
    const where = repeated.prisma.auditEntry.findMany.mock.calls[0]?.[0].where;
    expect(Date.now() - where.timestamp.gt.getTime()).toBeLessThanOrEqual(15 * 60_000 + 1000);
    expect(where.after).toEqual({ path: ['part'], equals: 'profile' });
  });
});

describe('personnel directory search and outbound queue', () => {
  it('requires every word in a name and takes wildcards literally', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const service = new PersonnelQueryService(
      { $queryRaw: queryRaw } as unknown as PrismaService,
      {} as never,
    );

    await service.directory(ids.actor, { search: ' Ada  Love_lace 100% ' });

    const query = queryRaw.mock.calls[0]?.[0] as { values: unknown[] };
    expect(query.values).toEqual(expect.arrayContaining(['%Ada%', '%Love\\_lace%', '%100\\%%']));
  });

  it('returns only the changes that still have to be synchronised by default', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const service = new PersonnelQueryService(
      { personnelChangeOutbox: { findMany } } as unknown as PrismaService,
      {} as never,
    );

    await service.outbound(ids.actor, ids.allowed, {});

    expect(findMany.mock.calls[0]?.[0].where).toMatchObject({ status: 'PENDING_SYNC' });
  });
});
