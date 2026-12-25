import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ProjectManagementService } from './project-management.service.js';

const ids = {
  actor: 'c00000000000000000000001',
  person: 'c00000000000000000000002',
  assignment: 'c00000000000000000000003',
  project: 'c00000000000000000000004',
};

function setup(employmentEndDate: Date | null) {
  const membership = {
    id: 'membership-1',
    projectId: ids.project,
    personId: ids.person,
    assignmentId: ids.assignment,
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: new Date('2026-02-01T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true, id: ids.project }]),
    project: { findUnique: vi.fn().mockResolvedValue({ id: ids.project, archivedAt: null }) },
    projectMembership: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue(membership),
    },
  };
  const prisma = { $transaction: vi.fn((callback) => callback(tx)) };
  const assignments = {
    selectAssignment: vi.fn().mockResolvedValue({
      id: ids.assignment,
      personId: ids.person,
      employmentStartDate: new Date('2026-01-01T00:00:00.000Z'),
      employmentEndDate,
    }),
  };
  const audit = { appendAudit: vi.fn().mockResolvedValue(undefined) };
  return {
    service: new ProjectManagementService(
      prisma as never,
      { assert: vi.fn() } as never,
      assignments as never,
      audit as never,
    ),
    tx,
    audit,
  };
}

describe('project appointment membership', () => {
  it('accepts a membership ending at the inclusive appointment end boundary', async () => {
    const { service, tx, audit } = setup(new Date('2026-01-31T00:00:00.000Z'));

    await expect(
      service.addMember(ids.actor, ids.project, {
        personId: ids.person,
        assignmentId: ids.assignment,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: '2026-02-01T00:00:00.000Z',
      }),
    ).resolves.toMatchObject({ assignmentId: ids.assignment });
    expect(tx.projectMembership.create).toHaveBeenCalled();
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PROJECT_MEMBERSHIP_CREATED' }),
      tx,
    );
  });

  it('rejects an open membership for a finite appointment', async () => {
    const { service, tx } = setup(new Date('2026-01-31T00:00:00.000Z'));

    await expect(
      service.addMember(ids.actor, ids.project, {
        personId: ids.person,
        assignmentId: ids.assignment,
        effectiveFrom: '2026-01-01T00:00:00.000Z',
        effectiveTo: null,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.projectMembership.create).not.toHaveBeenCalled();
  });
});

describe('project corrections and archiving', () => {
  const parentId = 'c00000000000000000000005';
  const archivedAt = new Date('2026-03-01T00:00:00.000Z');

  function projects(options: { archived?: boolean; parentArchived?: boolean; open?: boolean }) {
    const record = {
      id: ids.project,
      code: 'P1',
      name: 'Old name',
      parentId,
      organizationUnitId: 'c00000000000000000000006',
      managerId: ids.person,
      costCentre: null,
      fundingReference: null,
      budgetHours: 100,
      archivedAt: options.archived ? archivedAt : null,
      createdAt: archivedAt,
      updatedAt: archivedAt,
    };
    const { service, tx, audit } = setup(null);
    const locks: unknown[] = [];
    const project = {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === parentId
          ? { ...record, id: parentId, archivedAt: options.parentArchived ? archivedAt : null }
          : record,
      ),
      findFirst: vi.fn(async () => (options.open ? { id: 'child' } : null)),
      update: vi.fn(async ({ data }: { data: object }) => ({ ...record, ...data })),
    };
    Object.assign(tx, { project });
    tx.$queryRaw.mockImplementation(async (_sql: unknown, ...values: unknown[]) => {
      locks.push(...values);
      return [{ acquired: true, id: ids.project }];
    });
    return { service, project, audit, locks };
  }

  it('changes only the sent fields and records them before and after', async () => {
    const { service, project, audit } = projects({});
    await expect(
      service.update(ids.actor, ids.project, { name: 'New name', budgetHours: 250 }),
    ).resolves.toMatchObject({ name: 'New name', budgetHours: 250, code: 'P1' });
    expect(project.update).toHaveBeenCalledWith({
      where: { id: ids.project },
      data: { name: 'New name', budgetHours: 250 },
    });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PROJECT_UPDATED',
        before: { name: 'Old name', budgetHours: 100 },
        after: { name: 'New name', budgetHours: 250 },
      }),
      expect.anything(),
    );
  });

  it('rejects empty changes and fields that decide identity or access', async () => {
    const { service, project } = projects({});
    for (const payload of [{}, { code: 'P2' }, { organizationUnitId: parentId }, { parentId }])
      await expect(service.update(ids.actor, ids.project, payload)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    expect(project.update).not.toHaveBeenCalled();
  });

  it('refuses to change an archived project', async () => {
    const { service, project } = projects({ archived: true });
    await expect(
      service.update(ids.actor, ids.project, { name: 'New name' }),
    ).rejects.toMatchObject({ response: { code: 'PROJECT_ARCHIVED' } });
    expect(project.update).not.toHaveBeenCalled();
  });

  it('archives a parent only after its subprojects', async () => {
    const blocked = projects({ open: true });
    await expect(blocked.service.archive(ids.actor, ids.project)).rejects.toMatchObject({
      response: { code: 'PROJECT_HAS_OPEN_SUBPROJECTS' },
    });
    expect(blocked.project.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { parentId: ids.project, archivedAt: null } }),
    );
    expect(blocked.project.update).not.toHaveBeenCalled();

    const free = projects({});
    await free.service.archive(ids.actor, ids.project);
    expect(free.project.update).toHaveBeenCalledTimes(1);
  });

  it('reopens an archived project, but not below an archived parent', async () => {
    const open = projects({ archived: true });
    await expect(open.service.unarchive(ids.actor, ids.project)).resolves.toMatchObject({
      archivedAt: null,
    });
    expect(open.locks).toContain(`cueq:project-write:${parentId}`);
    expect(open.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PROJECT_UNARCHIVED' }),
      expect.anything(),
    );

    const below = projects({ archived: true, parentArchived: true });
    await expect(below.service.unarchive(ids.actor, ids.project)).rejects.toMatchObject({
      response: { code: 'PARENT_PROJECT_ARCHIVED' },
    });
    expect(below.project.update).not.toHaveBeenCalled();
  });
});
