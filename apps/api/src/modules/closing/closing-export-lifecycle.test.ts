import { BadRequestException } from '@nestjs/common';
import { ClosingStatus, Role, type Prisma } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { buildClosingExportArtifact } from './closing-export-artifact.js';
import { runClosingExportLifecycle } from './closing-export-lifecycle.js';

const period = {
  id: 'period-1',
  status: ClosingStatus.EXPORTED,
  organizationUnitId: 'ou-1',
  periodStart: new Date('2026-03-01T00:00:00.000Z'),
  periodEnd: new Date('2026-03-31T23:59:59.000Z'),
};

function account(id: string, periodStart: string, periodEnd: string) {
  return {
    id,
    personId: 'person-1',
    assignmentId: 'assignment-1',
    periodStart: new Date(periodStart),
    periodEnd: new Date(periodEnd),
    targetHours: 80,
    actualHours: 81,
    balance: 1,
    overtimeHours: 0,
  };
}

/** A transaction with stored export runs; `runs` are latest first. */
function world(status: ClosingStatus, runs: Array<Record<string, unknown>> = []) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'run-new',
    ...data,
  }));
  const update = vi.fn();
  const findPeople = vi.fn(async () => [{ id: 'person-1', externalId: 'P-0815' }]);
  const tx = {
    $queryRaw: vi.fn(async () => [{ acquired: true }]),
    closingPeriod: { findUnique: async () => ({ ...period, status }), update: vi.fn() },
    person: { findMany: findPeople },
    exportRun: {
      findUnique: async () => runs[0] ?? null,
      findFirst: async () => runs[0] ?? null,
      count: async () => runs.length,
      create,
      update,
    },
  } as unknown as Prisma.TransactionClient;
  const appendAudit = vi.fn();
  const resolveInterval = vi.fn();
  const start = (accounts: Array<ReturnType<typeof account>>, format = 'CSV_V3') =>
    runClosingExportLifecycle(tx, period.id, format, { id: 'actor-1', role: Role.HR }, {
      assignmentHelper: { resolveInterval },
      auditHelper: { appendAudit },
      eventOutboxHelper: { enqueueDomainEvent: vi.fn() },
      timeAccounts: { assertCompleteForClosing: async () => accounts },
    } as never);
  return { tx, start, create, update, appendAudit, resolveInterval, findPeople };
}

const march = () => account('account-1', '2026-03-01T00:00:00.000Z', '2026-03-31T23:59:59.000Z');

describe('closing export lifecycle appointment accounts', () => {
  it('writes the accounts of the check without asking again per account', async () => {
    const accounts = Array.from({ length: 600 }, (_, index) => ({
      ...march(),
      assignmentId: `assignment-${String(index).padStart(3, '0')}`,
    }));
    const f = world(ClosingStatus.CLOSED);

    await expect(f.start(accounts)).resolves.toMatchObject({ recordCount: 600 });
    expect(f.resolveInterval).not.toHaveBeenCalled();
    expect(f.findPeople).toHaveBeenCalledTimes(1);
    // Period lock and employment population lock.
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('answers with the run only, and audits every further call', async () => {
    const stored = {
      id: 'run-1',
      format: 'CSV_V1',
      checksum: buildClosingExportArtifact([march()], 'CSV_V1', period.id).checksum,
      artifact: 'historical-v1-bytes\n',
      contentType: 'text/csv',
      recordCount: 1,
    };
    const f = world(ClosingStatus.EXPORTED, [stored]);

    await expect(f.start([march()], 'CSV_V1')).resolves.toEqual({
      runId: 'run-1',
      format: 'CSV_V1',
      checksum: stored.checksum,
      recordCount: 1,
    });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_EXPORT_REPEATED', entityId: 'run-1' }),
      expect.anything(),
    );
  });

  it('reports why an export is rejected in readable text, not as [object Object]', async () => {
    const rejection = await world(ClosingStatus.REVIEW)
      .start([march()])
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(BadRequestException);
    expect((rejection as BadRequestException).getResponse()).toMatchObject({
      message: 'Can only export from APPROVED.',
      details: [expect.objectContaining({ code: 'INVALID_CLOSING_TRANSITION' })],
    });
  });
});

describe('closing export after an earlier export', () => {
  const checksumOf = (row: ReturnType<typeof account>, format: string) =>
    buildClosingExportArtifact([row], format, period.id).checksum;

  type Run = {
    id: string;
    format: string;
    checksum: string;
    artifact: string;
    contentType: string;
  };
  const run = (id: string, format: string, checksum: string): Run => ({
    id,
    format,
    checksum,
    artifact: 'stored',
    contentType: 'text/csv',
  });

  /** `runs` are the stored export runs, latest first. */
  function exportWith(status: ClosingStatus, runs: Run[], current = march()) {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'run-new',
      ...data,
    }));
    const update = vi.fn(async ({ where }: { where: { id: string } }) =>
      runs.find((entry) => entry.id === where.id),
    );
    const tx = {
      $queryRaw: async () => [{ acquired: true }],
      closingPeriod: { findUnique: async () => ({ ...period, status }), update: vi.fn() },
      person: { findMany: async () => [] },
      exportRun: {
        findUnique: async ({ where }: { where: { closingPeriodId_format_checksum: Run } }) => {
          const key = where.closingPeriodId_format_checksum;
          return (
            runs.find((entry) => entry.format === key.format && entry.checksum === key.checksum) ??
            null
          );
        },
        findFirst: async () => runs[0] ?? null,
        count: async () => runs.length,
        create,
        update,
      },
    } as unknown as Prisma.TransactionClient;
    const enqueueDomainEvent = vi.fn();
    const appendAudit = vi.fn();
    const start = (format = 'CSV_V3') =>
      runClosingExportLifecycle(tx, period.id, format, { id: 'actor-1', role: Role.HR }, {
        assignmentHelper: { resolveInterval: async () => ({ organizationUnitId: 'ou-1' }) },
        auditHelper: { appendAudit },
        eventOutboxHelper: { enqueueDomainEvent },
        timeAccounts: { assertCompleteForClosing: async () => [current] },
      } as never);
    return { start, create, update, enqueueDomainEvent, appendAudit };
  }

  const earlier = () => run('run-1', 'CSV_V3', checksumOf(march(), 'CSV_V3'));
  const corrected = () => ({ ...march(), actualHours: 89, balance: 9 });

  it('refuses new numbers for an exported month without a correction round', async () => {
    const f = exportWith(ClosingStatus.EXPORTED, [earlier()], corrected());
    await expect(f.start()).rejects.toMatchObject({
      status: 409,
      response: { code: 'CLOSING_EXPORT_CHANGED' },
    });
    await expect(f.start('XML_V2')).rejects.toBeDefined();
    expect(f.create).not.toHaveBeenCalled();
  });

  it('still offers the same numbers in another format', async () => {
    const f = exportWith(ClosingStatus.EXPORTED, [earlier()]);
    await f.start('XML_V2');
    expect(f.create).toHaveBeenCalledTimes(1);
  });

  it('says that a corrected file replaces the earlier one', async () => {
    const f = exportWith(ClosingStatus.CLOSED, [earlier()], corrected());
    await f.start();
    expect(f.enqueueDomainEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'export.ready',
        payload: expect.objectContaining({ revision: 2, supersedesExportRunId: 'run-1' }),
      }),
      expect.anything(),
    );
  });

  it('announces nothing when a round ends with the file payroll already has', async () => {
    const f = exportWith(ClosingStatus.CLOSED, [earlier()]);
    await f.start();
    expect(f.enqueueDomainEvent).not.toHaveBeenCalled();
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_EXPORTED' }),
      expect.anything(),
    );
  });

  it('announces a return to earlier numbers and makes that file the latest again', async () => {
    const later = run('run-2', 'CSV_V3', checksumOf(corrected(), 'CSV_V3'));
    const f = exportWith(ClosingStatus.CLOSED, [later, earlier()]);
    await f.start();
    expect(f.update).toHaveBeenCalledWith({
      where: { id: 'run-1' },
      data: { exportedAt: expect.any(Date) },
    });
    expect(f.enqueueDomainEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ supersedesExportRunId: 'run-2' }),
      }),
      expect.anything(),
    );
  });

  it('still compares with a file of an older format', async () => {
    const old = run('run-1', 'CSV_V2', checksumOf(march(), 'CSV_V2'));
    const same = exportWith(ClosingStatus.EXPORTED, [old]);
    await same.start('CSV_V3');
    expect(same.create).toHaveBeenCalledTimes(1);

    const changed = exportWith(ClosingStatus.EXPORTED, [old], corrected());
    await expect(changed.start('CSV_V3')).rejects.toMatchObject({
      response: { code: 'CLOSING_EXPORT_CHANGED' },
    });
  });
});
