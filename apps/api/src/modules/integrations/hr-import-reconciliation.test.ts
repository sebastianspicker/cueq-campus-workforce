import { ConflictException } from '@nestjs/common';
import { Role, type Prisma } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { reconcileHrImportRows } from './hr-import-reconciliation.helper.js';
import { validateHrImportRows, type ParsedHrImportRow } from './hr-import-validation.js';

const cuid = (n: number) => `c${String(n).padStart(24, '0')}`;

const row = (index: number, over: Partial<ParsedHrImportRow> = {}): ParsedHrImportRow => ({
  externalId: `person-${index}`,
  firstName: 'Test',
  lastName: String(index),
  email: `person-${index}@example.test`,
  ...over,
});

const stored = (index: number) => ({
  id: `id-${index}`,
  externalId: `person-${index}`,
  email: `person-${index}@example.test`,
  firstName: 'Test',
  lastName: String(index),
  role: Role.EMPLOYEE,
  employmentStartDate: null,
  employmentEndDate: null,
  organizationUnitId: cuid(1),
  supervisorId: null,
  workTimeModelId: cuid(2),
  personnelFields: [],
  employmentAssignments: [
    {
      id: `appointment-${index}`,
      employmentStartDate: null,
      employmentEndDate: null,
      terms: [
        {
          id: `term-${index}`,
          effectiveFrom: null,
          effectiveTo: null,
          organizationUnitId: cuid(1),
          supervisorId: null,
          workTimeModelId: cuid(2),
          weeklyHours: 40,
          dailyTargetHours: 8,
          workingDays: [1, 2, 3, 4, 5],
          employmentGroupId: cuid(3),
          holidayCalendarId: cuid(4),
          recordsTime: true,
          policyReferences: {},
        },
      ],
    },
  ],
});

type Sql = { strings?: string[]; values?: unknown[] } & readonly unknown[];
const text = (query: Sql) => (query.strings ?? (query as unknown as string[])).join('?');

function setup(people: object[] = []) {
  const statements: string[] = [];
  const locked: unknown[] = [];
  const tx = {
    person: {
      findMany: vi.fn().mockResolvedValueOnce(people).mockResolvedValue([]),
      createManyAndReturn: vi.fn(async ({ data }: { data: Array<{ externalId: string }> }) =>
        data.map((person) => ({ id: `id-${person.externalId}`, ...person })),
      ),
      updateMany: vi.fn(),
    },
    organizationUnit: {
      findMany: vi.fn(async () => [{ id: cuid(1), name: 'Unit' }]),
      createManyAndReturn: vi.fn(async ({ data }: { data: Array<{ name: string }> }) =>
        data.map(({ name }, index) => ({ id: cuid(10 + index), name })),
      ),
    },
    workTimeModel: {
      findMany: vi.fn(async () => [
        { id: cuid(2), name: 'Model', weeklyHours: 40, dailyTargetHours: 8 },
      ]),
      createManyAndReturn: vi.fn(async ({ data }: { data: Array<{ name: string }> }) =>
        data.map((model, index) => ({ id: cuid(20 + index), ...model })),
      ),
      update: vi.fn(),
    },
    closingPeriod: { findMany: vi.fn(async () => []) },
    $executeRaw: vi.fn(async (query: Sql) => {
      statements.push(text(query));
      return 1;
    }),
    $queryRaw: vi.fn(async (query: Sql, ...values: unknown[]) => {
      if (text(query).includes('unnest')) locked.push(values[0]);
      return text(query).includes('pg_try') ? [{ acquired: true }] : [];
    }),
  };
  const dependencies = {
    employment: {
      prepareTerm: vi.fn(async () => null),
      writeTerm: vi.fn(async () => ({ review: [] })),
      endAppointment: vi.fn(),
    },
    auditHelper: { appendAuditMany: vi.fn() },
  };
  const run = (...input: ParsedHrImportRow[]) =>
    reconcileHrImportRows(
      tx as unknown as Prisma.TransactionClient,
      dependencies as never,
      validateHrImportRows(input).rows,
      new Set(input.map((entry) => entry.externalId)),
    );
  const audits = () =>
    dependencies.auditHelper.appendAuditMany.mock.calls[0]![0] as Array<Record<string, unknown>>;
  return { tx, dependencies, statements, locked, run, audits };
}

describe('HR import reconciliation', () => {
  it('creates 1,001 new people in batches of at most 500 with cuid unit and model ids', async () => {
    const { tx, run, statements } = setup();

    await expect(
      run(...Array.from({ length: 1_001 }, (_, index) => row(index))),
    ).resolves.toMatchObject({ createdRows: 1_001, updatedRows: 0, skippedRows: 0 });

    const batches = tx.person.createManyAndReturn.mock.calls.map(([args]) => args.data);
    expect(batches.map((batch) => batch.length)).toEqual([500, 500, 1]);
    expect(batches[0]![0]).toMatchObject({
      organizationUnitId: cuid(10),
      workTimeModelId: cuid(20),
    });
    expect(statements.some((sql) => sql.includes('"supervisorId" = data'))).toBe(false);
  });

  it('writes stated hours to the appointment and leaves the shared model alone', async () => {
    const { run, statements, tx } = setup();

    await run(row(1, { workTimeModel: 'Model', weeklyHours: '20', dailyTargetHours: '4' }), row(2));

    expect(tx.workTimeModel.update).not.toHaveBeenCalled();
    const hours = statements.filter((sql) => sql.includes('UPDATE employment_terms'));
    expect(hours).toHaveLength(1);
  });

  it('neither locks nor writes a person whose row changes nothing', async () => {
    const { run, locked, statements, audits } = setup([stored(1), stored(2)]);

    await expect(run(row(1), row(2, { lastName: 'Married' }))).resolves.toMatchObject({
      updatedRows: 1,
      unchangedRows: 1,
    });

    expect(locked).toEqual([['cueq:person-write:id-2']]);
    expect(statements.filter((sql) => sql.includes('"supervisorId" = data'))).toEqual([]);
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'HR_MASTER_PERSON_UPDATED',
        entityId: 'id-2',
        before: { lastName: '2' },
        after: { lastName: 'Married' },
      }),
    ]);
  });

  it('records old and new role of a changed person', async () => {
    const { run, audits } = setup([stored(1)]);

    await run(row(1, { role: 'TEAM_LEAD' }));

    expect(audits()[0]).toMatchObject({
      before: { role: 'EMPLOYEE' },
      after: { role: 'TEAM_LEAD' },
    });
  });

  it('appends a dated term through the people module and reports a refused one', async () => {
    const { run, dependencies, statements, audits } = setup([stored(1), stored(2)]);
    dependencies.employment.writeTerm.mockRejectedValueOnce(
      new ConflictException({ code: 'TERM_CONFLICTS', message: 'Records cross the start.' }),
    );
    const change = { weeklyHours: '20', changeDate: '2099-01-01' };

    const result = await run(row(1, change), row(2, change), row(3));

    expect(result).toMatchObject({
      createdRows: 1,
      updatedRows: 1,
      skippedRows: 1,
      termsAppended: ['person-2'],
      issues: [expect.objectContaining({ externalId: 'person-1', code: 'TERM_CONFLICTS' })],
    });
    expect(statements.filter((sql) => sql.includes('SAVEPOINT'))).toEqual([
      'SAVEPOINT hr_import_person',
      'ROLLBACK TO SAVEPOINT hr_import_person',
      'SAVEPOINT hr_import_person',
      'RELEASE SAVEPOINT hr_import_person',
    ]);
    expect(audits().map((entry) => entry.entityId)).toEqual(['id-person-3', 'id-2']);
  });

  it('lists staff missing from the feed and supervisors who may not approve', async () => {
    const { tx, run } = setup();
    tx.person.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ externalId: 'gone' }, { externalId: 'person-0' }]);

    await expect(run(row(0), row(1, { supervisorExternalId: 'person-0' }))).resolves.toMatchObject({
      missingFromFeed: { count: 1, externalIds: ['gone'] },
      supervisorsWithoutApprovalRole: ['person-0'],
    });
  });
});

describe('HR import reconciliation: roles and approval routing', () => {
  const changes = () => [
    row(1, { role: 'TEAM_LEAD', weeklyHours: '40' }),
    row(2, { supervisorExternalId: 'person-1', changeDate: '2099-01-01' }),
  ];

  it('writes a changed role before any new term is routed', async () => {
    const { tx, dependencies, run } = setup([stored(1), stored(2)]);

    await run(...changes());

    expect(tx.person.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['id-1'] } },
      data: { role: Role.TEAM_LEAD },
    });
    expect(tx.person.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      dependencies.employment.prepareTerm.mock.invocationCallOrder[0]!,
    );
  });

  it('takes the role back from a row that the appointment rules refuse', async () => {
    const { tx, dependencies, run } = setup([stored(1), stored(2)]);
    dependencies.employment.prepareTerm.mockRejectedValue(
      new ConflictException({ code: 'TERM_CONFLICTS', message: 'Refused.' }),
    );

    await run(row(1, { role: 'TEAM_LEAD', weeklyHours: '30', changeDate: '2099-01-01' }), row(2));

    expect(tx.person.updateMany.mock.calls.map(([args]) => args.data)).toEqual([
      { role: Role.TEAM_LEAD },
      { role: Role.EMPLOYEE },
    ]);
  });
});
