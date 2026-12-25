import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { finalizeHrImportRun, reconcileHrImportRows } from './hr-import-reconciliation.helper.js';
import { runHrImport } from './hr-import-runner.js';

vi.mock('./hr-import-reconciliation.helper.js', () => ({
  finalizeHrImportRun: vi.fn(async (_audit: unknown, summary: object) => summary),
  reconcileHrImportRows: vi.fn(async () => ({
    createdRows: 1,
    updatedRows: 0,
    skippedRows: 0,
    issues: [],
  })),
}));

const token = 'dev-hr-token';
const csv = 'externalId,firstName,lastName,email\nE1,Ada,Lovelace,ada@example.test';

function setup(acquired = true) {
  const $transaction = vi.fn((run: (tx: object) => unknown) =>
    run({ $queryRaw: async () => [{ acquired }] }),
  );
  const provider = { fetchMasterRecords: vi.fn(async () => []) };
  const dependencies = { prisma: { $transaction }, provider, auditHelper: {} } as never;
  const run = (payload: object) => runHrImport(dependencies, token, payload);
  return { $transaction, provider, run };
}

beforeEach(() => {
  vi.mocked(finalizeHrImportRun).mockClear();
  vi.mocked(reconcileHrImportRows).mockClear();
});

describe('HR import run', () => {
  it('imports a valid file and records the counts', async () => {
    await expect(setup().run({ csv, sourceFile: 'people.csv' })).resolves.toMatchObject({
      sourceFile: 'people.csv',
      totalRows: 1,
      createdRows: 1,
      errorCount: 0,
    });
  });

  it('writes nothing for a file with an invalid row or a broken structure', async () => {
    const { $transaction, run } = setup();
    await expect(run({ csv: `${csv}\nE1,Ada,Again,other@example.test` })).rejects.toMatchObject({
      response: { code: 'HR_IMPORT_VALIDATION_FAILED' },
    });
    await expect(run({ csv: `${csv},surplus` })).rejects.toThrow(/line 2 has 5 cells, expected 4/u);
    await expect(run({ csv: `${csv},surplus` })).rejects.toBeInstanceOf(BadRequestException);
    expect($transaction).not.toHaveBeenCalled();
  });

  it('answers with a retryable conflict while another import runs, without a failed run', async () => {
    const rejection = await setup(false)
      .run({ csv })
      .catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(ConflictException);
    expect((rejection as ConflictException).getResponse()).toMatchObject({
      code: 'HR_IMPORT_IN_PROGRESS',
      retryable: true,
    });
    expect(finalizeHrImportRun).not.toHaveBeenCalled();
  });

  it('records a failed run in a transaction of its own when the import breaks', async () => {
    const { $transaction, run } = setup();
    vi.mocked(reconcileHrImportRows).mockRejectedValueOnce(new Error('unique constraint'));
    await expect(run({ csv })).resolves.toMatchObject({
      createdRows: 0,
      errorCount: 1,
      errors: ['unique constraint'],
    });
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it('imports the valid rows of a file and reports the invalid one', async () => {
    await expect(
      setup().run({ csv: `${csv}\nE2,,Lovelace,two@example.test` }),
    ).resolves.toMatchObject({ totalRows: 2, skippedRows: 1, errorCount: 1 });
  });

  it('rejects an empty payload without recording a successful run', async () => {
    const { $transaction, run } = setup();
    for (const payload of [{}, { csv: '' }, { source: 'API' }]) {
      await expect(run(payload)).rejects.toMatchObject({ response: { code: 'HR_IMPORT_EMPTY' } });
    }
    expect($transaction).not.toHaveBeenCalled();
    expect(finalizeHrImportRun).not.toHaveBeenCalled();
  });

  it('records a failed run when another write stops an accepted import', async () => {
    const conflict = new ConflictException({ code: 'EMPLOYMENT_POPULATION_WRITE_IN_PROGRESS' });
    vi.mocked(reconcileHrImportRows).mockRejectedValueOnce(conflict);

    await expect(setup().run({ csv })).rejects.toBe(conflict);
    expect(finalizeHrImportRun).toHaveBeenCalledTimes(1);
  });

  it('records a failed run when the provider cannot be read', async () => {
    const { provider, run } = setup();
    provider.fetchMasterRecords.mockRejectedValueOnce(new Error('unreachable'));

    await expect(run({ source: 'API' })).rejects.toThrow('unreachable');
    expect(finalizeHrImportRun).toHaveBeenCalledTimes(1);
  });

  it('reads from the configured provider for source API', async () => {
    const { provider, run } = setup();
    provider.fetchMasterRecords.mockResolvedValueOnce([
      { externalId: 'E1', firstName: 'Ada', lastName: 'L', email: 'ada@example.test' },
    ] as never);
    await run({ source: 'API' });
    expect(provider.fetchMasterRecords).toHaveBeenCalledTimes(1);
  });
});
