import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmploymentManagementService } from './employment-management.service.js';

const cuid = (n: number) => `c${String(n).padStart(24, '0')}`;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const actor = cuid(1);
const person = cuid(2);
const appointment = cuid(3);
const unit = cuid(4);
const otherUnit = cuid(5);
const calendar = cuid(6);
const group = cuid(7);
const lead = cuid(8);
const newLead = cuid(9);
const updatedAt = new Date('2099-01-01T08:00:00.000Z');

type Row = Record<string, unknown>;
const value = (raw: unknown) =>
  raw instanceof Date ? raw.getTime() : raw instanceof Prisma.Decimal ? raw.toNumber() : raw;
const operators: Record<string, (actual: never, expected: never) => boolean> = {
  lt: (a, b) => a !== null && a < b,
  lte: (a, b) => a !== null && a <= b,
  gt: (a, b) => a !== null && a > b,
  gte: (a, b) => a !== null && a >= b,
  not: (a, b) => a !== b,
  in: (a, b) => (b as unknown[]).includes(a),
};
/** Applies the Prisma filters used here, so that a missing filter shows up as a failing test. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (filter === undefined) return true;
    if (key === 'OR') return (filter as Row[]).some((part) => matches(row, part));
    if (filter === null || typeof filter !== 'object' || filter instanceof Date)
      return value(row[key]) === value(filter);
    return Object.entries(filter).every(([name, expected]) => {
      if (expected === undefined) return true;
      const operator = operators[name];
      return operator
        ? operator(value(row[key]) as never, value(expected) as never)
        : matches(row[key] as Row, { [name]: expected });
    });
  });
}
function table(rows: Row[]) {
  return {
    rows,
    findUnique: vi.fn(async ({ where }) => {
      const found = rows.find((row) => matches(row, where));
      return found ? { ...found } : null;
    }),
    findMany: vi.fn(async ({ where, take }) =>
      rows
        .filter((row) => matches(row, where))
        .slice(0, take)
        .map((row) => ({ ...row })),
    ),
    update: vi.fn(async ({ where, data }) =>
      Object.assign(rows.find((row) => matches(row, where)) as Row, data),
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      const found = rows.filter((row) => matches(row, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    }),
    deleteMany: vi.fn(async ({ where }) => {
      for (const row of rows.filter((entry) => matches(entry, where)))
        rows.splice(rows.indexOf(row), 1);
    }),
    create: vi.fn(async ({ data }) => {
      const row = { id: cuid(900 + rows.length), createdAt: updatedAt, updatedAt, ...data };
      rows.push(row);
      return row;
    }),
  };
}
function term(overrides: Row = {}): Row {
  return {
    id: cuid(20),
    assignmentId: appointment,
    effectiveFrom: null,
    effectiveTo: null,
    organizationUnitId: unit,
    supervisorId: lead,
    workTimeModelId: null,
    weeklyHours: new Prisma.Decimal(39.83),
    dailyTargetHours: new Prisma.Decimal(7.97),
    workingDays: [1, 2, 3, 4, 5],
    employmentGroupId: group,
    holidayCalendarId: calendar,
    recordsTime: true,
    policyReferences: {},
    createdAt: updatedAt,
    ...overrides,
  };
}
type Rows = Partial<
  Record<
    | 'terms'
    | 'bookings'
    | 'absences'
    | 'accounts'
    | 'shifts'
    | 'rotations'
    | 'workflows'
    | 'grants'
    | 'periods',
    Row[]
  >
>;
function fixture(rows: Rows = {}, assignment: Row = {}) {
  const terms = table(rows.terms ?? [term()]);
  const sorted = terms.findMany.getMockImplementation() as (args: Row) => Promise<Row[]>;
  terms.findMany.mockImplementation(async ({ take, ...args }) =>
    (await sorted(args))
      .sort((a, b) => Number(b['effectiveFrom'] ?? 0) - Number(a['effectiveFrom'] ?? 0))
      .slice(0, take),
  );
  terms.create.mockImplementation(async ({ data }) => {
    const row = term({
      ...data,
      id: cuid(21),
      weeklyHours: new Prisma.Decimal(data.weeklyHours),
      dailyTargetHours: new Prisma.Decimal(data.dailyTargetHours),
    });
    terms.rows.push(row);
    return row as never;
  });
  const owned = (list: Row[] = []) =>
    table(list.map((row) => ({ assignmentId: appointment, ...row })));
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: person, acquired: true }]),
    person: table([
      { id: person, employmentEndDate: null },
      { id: lead },
      { id: newLead },
      { id: actor },
    ]),
    employmentAssignment: table([
      {
        id: appointment,
        personId: person,
        label: 'Library',
        employmentStartDate: null,
        employmentEndDate: null,
        openingBalanceHours: null,
        openingLeaveYear: null,
        openingLeaveDays: null,
        createdAt: updatedAt,
        updatedAt,
        ...assignment,
      },
    ]),
    organizationUnit: table([{ id: unit }, { id: otherUnit }]),
    employmentGroup: table([{ id: group }]),
    holidayCalendar: table([
      { id: calendar, holidayDates: ['2099-08-05'], region: null },
      { id: cuid(60), holidayDates: [], region: null },
    ]),
    employmentTerm: terms,
    booking: owned(rows.bookings),
    absence: owned(rows.absences),
    timeAccount: owned(rows.accounts),
    shiftAssignment: owned(rows.shifts),
    onCallRotation: owned(rows.rotations),
    workflowInstance: owned(rows.workflows),
    capabilityGrant: table(rows.grants ?? []),
    closingPeriod: table(rows.periods ?? []),
  };
  const audit = { appendAudit: vi.fn() };
  const closing = { assertClosingPeriodsUnlockedForRangesInTransaction: vi.fn() };
  const workflows = {
    buildWorkflowAssignment: vi.fn(async ({ preferredApproverId }) => ({
      approverId: preferredApproverId ?? null,
      dueAt: day('2099-01-03'),
      delegationTrail: [preferredApproverId],
    })),
  };
  const absenceDays = { recount: vi.fn().mockResolvedValue([]) };
  const capabilities = { assert: vi.fn() };
  const service = new EmploymentManagementService(
    {
      $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
    } as never,
    capabilities as never,
    audit as never,
    closing as never,
    absenceDays as never,
    workflows as never,
    { append: vi.fn() } as never,
  );
  return { service, tx, audit, closing, absenceDays, workflows, capabilities };
}
const payload = {
  effectiveFrom: '2099-02-01T00:00:00.000Z',
  effectiveTo: null as string | null,
  organizationUnitId: unit,
  supervisorId: lead as string | null,
  workTimeModelId: null,
  weeklyHours: 20,
  dailyTargetHours: 4,
  workingDays: [1, 2, 3, 4, 5],
  employmentGroupId: group,
  holidayCalendarId: calendar,
  policyReferences: {},
};
const absence = (from: string, to: string, status = 'APPROVED') => ({
  id: cuid(30),
  status,
  startDate: day(from),
  endDate: day(to),
  days: new Prisma.Decimal(9),
});
const appended = (f: ReturnType<typeof fixture>, overrides: Row = {}) =>
  f.service.appendTerm(actor, appointment, { ...payload, ...overrides }) as Promise<{
    review: Row[];
    recordsTime: boolean;
  }>;
/** The structured body of the refusal. */
async function refusal(action: Promise<unknown>) {
  const error = await action.then(
    () => null,
    (reason: { getResponse(): unknown }) => reason,
  );
  return error?.getResponse() as { code?: string; message: string; conflicts?: Row[] };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2099-01-10T10:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('appending a term', () => {
  it('shortens the open term and starts the new one on the same day', async () => {
    const f = fixture();
    await appended(f);
    expect(f.tx.employmentTerm.rows).toMatchObject([
      { effectiveTo: day('2099-02-01') },
      { effectiveFrom: day('2099-02-01'), effectiveTo: null },
    ]);
  });

  it('asks for rights in the unit that loses the appointment, not only in the new one', async () => {
    const f = fixture();
    const allowed = new Set([otherUnit]);
    f.capabilities.assert.mockImplementation(
      async (_actor: string, _name: string, scope: { organizationUnitId?: string }) => {
        if (!allowed.has(scope.organizationUnitId ?? '')) throw new ForbiddenException();
      },
    );
    await expect(appended(f, { organizationUnitId: otherUnit })).rejects.toMatchObject({
      status: 403,
    });
    allowed.add(unit);
    await expect(appended(f, { organizationUnitId: otherUnit })).resolves.toBeTruthy();
  });

  it('continues right after a term that already ended', async () => {
    const f = fixture({ terms: [term({ effectiveTo: day('2099-02-01') })] });
    await appended(f);
    expect(f.tx.employmentTerm.update).not.toHaveBeenCalled();
    expect(f.tx.employmentTerm.rows).toHaveLength(2);
  });

  it('names the gap after the last term', async () => {
    const f = fixture({ terms: [term({ effectiveTo: day('2099-01-15') })] });
    const refused = await refusal(appended(f));
    expect(refused.code).toBe('TERM_GAP');
    expect(refused.message).toContain('2099-01-15');
    expect(f.tx.employmentTerm.create).not.toHaveBeenCalled();
  });

  it('refuses a term before an existing later one', async () => {
    const f = fixture({ terms: [term({ effectiveFrom: day('2099-06-01') })] });
    expect(await refusal(appended(f))).toMatchObject({ code: 'TERM_NOT_LAST' });
  });

  it.each([
    ['an end without an end of the appointment', null, '2099-06-01T00:00:00.000Z'],
    ['no end although the appointment ends', day('2099-06-30'), null],
  ])('refuses %s', async (_name, employmentEndDate, effectiveTo) => {
    const f = fixture({}, { employmentEndDate });
    expect((await refusal(appended(f, { effectiveTo }))).message).toContain('end date');
  });

  it('is possible while the person is clocked in and despite cancelled leave', async () => {
    const f = fixture({
      bookings: [{ id: cuid(31), startTime: new Date('2099-01-10T08:00:00Z'), endTime: null }],
      absences: [
        absence('2099-01-28', '2099-02-10', 'CANCELLED'),
        absence('2099-01-28', '2099-02-10', 'REJECTED'),
      ],
    });
    await appended(f);
    expect(f.tx.employmentTerm.create).toHaveBeenCalledOnce();
  });

  it('names every record that crosses the first day', async () => {
    const f = fixture({
      absences: [absence('2099-01-28', '2099-02-10')],
      accounts: [{ id: cuid(32), periodStart: day('2099-01-15'), periodEnd: day('2099-02-15') }],
      rotations: [
        {
          id: cuid(33),
          organizationUnitId: unit,
          startTime: day('2099-01-30'),
          endTime: day('2099-02-06'),
        },
      ],
    });
    const refused = await refusal(appended(f));
    expect(refused.code).toBe('TERM_CONFLICTS');
    expect(refused.conflicts).toEqual([
      {
        kind: 'ABSENCE',
        id: cuid(30),
        from: '2099-01-28T00:00:00.000Z',
        to: '2099-02-10T00:00:00.000Z',
      },
      expect.objectContaining({ kind: 'TIME_ACCOUNT', id: cuid(32) }),
      expect.objectContaining({ kind: 'ON_CALL_ROTATION', id: cuid(33) }),
    ]);
    expect(f.tx.employmentTerm.update).not.toHaveBeenCalled();
  });

  it('has later leave counted again for the new working days and reports it', async () => {
    const f = fixture({ absences: [absence('2099-08-03', '2099-08-14')] });
    f.absenceDays.recount.mockResolvedValue([
      {
        id: cuid(30),
        startDate: day('2099-08-03'),
        endDate: day('2099-08-14'),
        previousDays: 9,
        days: 3,
      },
    ]);
    const { review } = await appended(f, { workingDays: [1, 3] });
    expect(f.absenceDays.recount).toHaveBeenCalledWith(f.tx, {
      actorId: actor,
      assignmentId: appointment,
      from: day('2099-02-01'),
      workingDays: [1, 3],
      holidayCalendar: expect.objectContaining({ holidayDates: ['2099-08-05'] }),
    });
    expect(review).toEqual([
      {
        kind: 'ABSENCE',
        id: cuid(30),
        from: '2099-08-03T00:00:00.000Z',
        to: '2099-08-14T00:00:00.000Z',
        reason: 'LEAVE_DAYS_CHANGED',
        previousDays: 9,
        days: 3,
      },
    ]);
  });

  it('leaves leave alone when neither working days nor holidays change', async () => {
    const f = fixture({ absences: [absence('2099-08-03', '2099-08-14')] });
    expect((await appended(f)).review).toEqual([]);
    expect(f.absenceDays.recount).not.toHaveBeenCalled();
    const moved = fixture();
    await appended(moved, { holidayCalendarId: cuid(60) });
    expect(moved.absenceDays.recount).toHaveBeenCalledOnce();
  });

  it('keeps later shifts and rotations and lists those of the old unit', async () => {
    const rows = {
      shifts: [
        {
          id: cuid(34),
          shift: {
            startTime: new Date('2099-03-01T06:00:00Z'),
            endTime: new Date('2099-03-01T14:00:00Z'),
            roster: { organizationUnitId: unit },
          },
        },
      ],
      rotations: [
        {
          id: cuid(33),
          organizationUnitId: unit,
          startTime: day('2099-03-06'),
          endTime: day('2099-03-13'),
        },
      ],
    };
    expect((await appended(fixture(rows))).review).toEqual([]);
    expect((await appended(fixture(rows), { organizationUnitId: otherUnit })).review).toMatchObject(
      [
        { kind: 'SHIFT', id: cuid(34), reason: 'OTHER_UNIT' },
        { kind: 'ON_CALL_ROTATION', id: cuid(33), reason: 'OTHER_UNIT' },
      ],
    );
  });

  it('reports rights beyond the own data that survive a change of unit', async () => {
    const grant = (id: number, overrides: Row = {}) => ({
      id: cuid(id),
      granteeId: person,
      capability: 'personnel.read',
      scope: 'GLOBAL',
      activeFrom: day('2098-01-01'),
      activeTo: null,
      revokedAt: null,
      ...overrides,
    });
    const rows = {
      grants: [
        grant(70),
        grant(71, { scope: 'SELF' }),
        grant(72, { revokedAt: day('2098-06-01') }),
        grant(73, { activeTo: day('2099-01-15') }),
        grant(74, { granteeId: lead }),
      ],
    };
    expect((await appended(fixture(rows))).review).toEqual([]);

    const f = fixture(rows);
    const { review } = await appended(f, { organizationUnitId: otherUnit });

    expect(review).toEqual([
      {
        kind: 'CAPABILITY_GRANT',
        id: cuid(70),
        from: day('2098-01-01').toISOString(),
        to: null,
        reason: 'ACTIVE_GRANT',
        previousDays: null,
        days: null,
        capability: 'personnel.read',
        scope: 'GLOBAL',
      },
    ]);
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'EMPLOYMENT_TERM_APPENDED',
        after: expect.objectContaining({
          activeGrants: [{ id: cuid(70), capability: 'personnel.read', scope: 'GLOBAL' }],
        }),
      }),
      f.tx,
    );
  });

  it('hands open leave requests after the change to the new supervisor', async () => {
    const request = {
      id: cuid(40),
      type: 'LEAVE_REQUEST',
      status: 'PENDING',
      entityType: 'Absence',
      entityId: cuid(30),
      approverId: lead,
    };
    const f = fixture({
      absences: [absence('2099-08-03', '2099-08-14', 'REQUESTED')],
      workflows: [request, { ...request, id: cuid(41), entityId: cuid(39) }],
    });
    await appended(f, { supervisorId: newLead });
    expect(f.tx.workflowInstance.rows.map((row) => row['approverId'])).toEqual([newLead, lead]);
    // Routing waits for its own lock, so it must run before the person lock is taken.
    const locks = f.tx.$queryRaw.mock.calls.findIndex((call) =>
      String(call[1]).startsWith('cueq:person-write'),
    );
    expect(f.workflows.buildWorkflowAssignment.mock.invocationCallOrder[0]).toBeLessThan(
      f.tx.$queryRaw.mock.invocationCallOrder[locks] ?? 0,
    );
  });

  it('moves an open request to take back approved days to the new supervisor too', async () => {
    const request = {
      id: cuid(40),
      type: 'LEAVE_REQUEST',
      status: 'PENDING',
      entityType: 'Absence',
      entityId: cuid(30),
      approverId: lead,
    };
    const f = fixture({
      absences: [absence('2099-08-03', '2099-08-14', 'APPROVED')],
      workflows: [request],
    });
    await appended(f, { supervisorId: newLead });
    expect(f.tx.workflowInstance.rows[0]?.['approverId']).toBe(newLead);
  });

  it('keeps an exemption from time recording unless the new term says otherwise', async () => {
    const exempt = () => fixture({ terms: [term({ recordsTime: false })] });
    expect((await appended(exempt())).recordsTime).toBe(false);
    expect((await appended(exempt(), { recordsTime: true })).recordsTime).toBe(true);
  });

  it('rejects boundaries that are not UTC midnight, except for day fractions', async () => {
    const f = fixture();
    await expect(appended(f, { effectiveFrom: '2099-01-31T22:00:00.000Z' })).rejects.toThrow(
      'Employment dates must be calendar dates (UTC midnight).',
    );
    await appended(f, {
      effectiveFrom: '2099-02-01T12:00:00.000Z',
      policyReferences: { timeAccountTargetProration: 'UTC_DAY_FRACTION' },
    });
    expect(f.tx.employmentTerm.create).toHaveBeenCalledOnce();
  });
});

describe('creating an appointment', () => {
  const input = {
    personId: person,
    sourceSystem: 'HR',
    externalAppointmentId: null,
    label: 'Library',
    employmentStartDate: payload.effectiveFrom as string | null,
    employmentEndDate: null as string | null,
    term: payload,
  };

  it.each([
    ['a first term that starts later', { employmentStartDate: '2099-01-01T00:00:00.000Z' }],
    ['a first term without a known start of the appointment', { employmentStartDate: null }],
    [
      'a term that ends although the appointment does not',
      { term: { ...payload, effectiveTo: '2099-04-01T00:00:00.000Z' } },
    ],
    [
      'a term that ends before the appointment',
      {
        employmentEndDate: '2099-06-30T00:00:00.000Z',
        term: { ...payload, effectiveTo: '2099-04-01T00:00:00.000Z' },
      },
    ],
  ])('refuses %s', async (_name, overrides) => {
    const f = fixture();
    await expect(f.service.create(actor, { ...input, ...overrides })).rejects.toMatchObject({
      status: 400,
    });
    expect(f.tx.employmentAssignment.create).not.toHaveBeenCalled();
  });

  it('moves the end date of the person to the end of the follow-on appointment', async () => {
    const f = fixture({}, { employmentEndDate: day('2098-12-31') });
    f.tx.person.rows[0]!['employmentEndDate'] = day('2098-12-31');
    f.tx.employmentAssignment.create.mockImplementationOnce(async ({ data }) => {
      const row = { ...data, id: cuid(901), createdAt: updatedAt, updatedAt };
      f.tx.employmentAssignment.rows.push(row);
      return row;
    });

    await f.service.create(actor, {
      ...input,
      employmentEndDate: '2100-12-31T00:00:00.000Z',
      term: { ...payload, effectiveTo: '2101-01-01T00:00:00.000Z' },
    });

    expect(f.tx.person.rows[0]).toMatchObject({ employmentEndDate: day('2100-12-31') });
  });

  it('stores opening values and whether time is recorded', async () => {
    const f = fixture();
    const opening = { openingBalanceHours: 12.5, openingLeaveYear: 2098, openingLeaveDays: 4 };
    f.tx.employmentAssignment.create.mockImplementationOnce(async ({ data }) => ({
      ...data,
      id: appointment,
      createdAt: updatedAt,
      updatedAt,
      openingBalanceHours: new Prisma.Decimal(data.openingBalanceHours),
      openingLeaveDays: new Prisma.Decimal(data.openingLeaveDays),
    }));
    const created = await f.service.create(actor, {
      ...input,
      ...opening,
      term: { ...payload, recordsTime: false },
    });
    expect(created).toMatchObject(opening);
    expect(f.tx.employmentAssignment.create.mock.calls[0]?.[0].data).toMatchObject({
      ...opening,
      terms: { create: { recordsTime: false } },
    });
    await expect(f.service.create(actor, { ...input, openingLeaveDays: 4 })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('changing the end date', () => {
  const change = (
    f: ReturnType<typeof fixture>,
    employmentEndDate: string | null,
    expected = updatedAt,
  ) =>
    f.service.changeEndDate(actor, appointment, {
      employmentEndDate: employmentEndDate && `${employmentEndDate}T00:00:00.000Z`,
      reason: 'Resignation',
      expectedUpdatedAt: expected.toISOString(),
    });

  it('ends an open appointment together with its last term and the person', async () => {
    const f = fixture();
    await expect(change(f, '2099-03-31')).resolves.toMatchObject({
      employmentEndDate: '2099-03-31T00:00:00.000Z',
    });
    expect(f.tx.employmentTerm.rows).toMatchObject([{ effectiveTo: day('2099-04-01') }]);
    expect(f.tx.person.rows[0]).toMatchObject({ employmentEndDate: day('2099-03-31') });
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'EMPLOYMENT_END_DATE_CHANGED',
        before: expect.objectContaining({ employmentEndDate: null }),
        after: { employmentEndDate: '2099-03-31T00:00:00.000Z' },
        reason: 'Resignation',
      }),
      f.tx,
    );
    const [ranges] = f.closing.assertClosingPeriodsUnlockedForRangesInTransaction.mock.calls[0] as [
      Row[],
    ];
    expect(ranges).toEqual([
      expect.objectContaining({ organizationUnitId: unit, from: day('2099-04-01') }),
    ]);
  });

  it('extends and removes an end date and checks only the days in between', async () => {
    const bounded = () =>
      fixture(
        { terms: [term({ effectiveTo: day('2099-04-01') })] },
        { employmentEndDate: day('2099-03-31') },
      );
    const extended = bounded();
    await change(extended, '2099-06-30');
    expect(extended.tx.employmentTerm.rows).toMatchObject([{ effectiveTo: day('2099-07-01') }]);
    const [ranges] = extended.closing.assertClosingPeriodsUnlockedForRangesInTransaction.mock
      .calls[0] as [Row[]];
    expect(ranges).toEqual([
      expect.objectContaining({
        from: day('2099-04-01'),
        to: new Date('2099-06-30T23:59:59.999Z'),
      }),
    ]);
    const open = bounded();
    await change(open, null);
    expect(open.tx.employmentTerm.rows).toMatchObject([{ effectiveTo: null }]);
  });

  it('removes planned terms after the new end and keeps their content in the audit', async () => {
    const f = fixture({
      terms: [
        term({ effectiveTo: day('2099-08-01') }),
        term({ id: cuid(21), effectiveFrom: day('2099-08-01'), organizationUnitId: otherUnit }),
      ],
    });
    await change(f, '2099-07-15');
    expect(f.tx.employmentTerm.rows).toMatchObject([
      { id: cuid(20), effectiveTo: day('2099-07-16') },
    ]);
    expect(f.audit.appendAudit.mock.calls[0]?.[0].before.removedTerms).toMatchObject([
      { id: cuid(21), weeklyHours: 39.83 },
    ]);
    const [ranges] = f.closing.assertClosingPeriodsUnlockedForRangesInTransaction.mock.calls[0] as [
      Row[],
    ];
    expect(ranges.map((range) => range['organizationUnitId'])).toEqual([unit, otherUnit]);
  });

  it('refuses records after the last day but not an empty split-off account', async () => {
    const empty = { targetHours: 0, actualHours: 0, overtimeHours: 0 };
    const after = {
      periodStart: day('2099-01-16'),
      periodEnd: new Date('2099-01-31T23:59:59.999Z'),
    };
    const worked = fixture({
      bookings: [
        {
          id: cuid(31),
          startTime: new Date('2099-01-20T08:00:00Z'),
          endTime: new Date('2099-01-20T16:00:00Z'),
        },
      ],
      accounts: [{ id: cuid(32), ...after, ...empty, targetHours: 80 }],
    });
    expect(await refusal(change(worked, '2099-01-15'))).toMatchObject({
      code: 'END_DATE_CONFLICTS',
      conflicts: [{ kind: 'BOOKING' }, { kind: 'TIME_ACCOUNT' }],
    });
    expect(worked.tx.employmentAssignment.update).not.toHaveBeenCalled();
    const split = fixture({ accounts: [{ id: cuid(32), ...after, ...empty }] });
    await change(split, '2099-01-15');
    expect(split.tx.employmentAssignment.update).toHaveBeenCalledOnce();
  });

  it('refuses an outdated form and an end before the start', async () => {
    const f = fixture({}, { employmentStartDate: day('2099-01-05') });
    expect(await refusal(change(f, '2099-03-31', day('2098-01-01')))).toMatchObject({
      code: 'EMPLOYMENT_CHANGED',
    });
    await expect(change(f, '2099-01-01')).rejects.toMatchObject({ status: 400 });
  });

  it('keeps the person active while another appointment continues', async () => {
    const f = fixture();
    f.tx.employmentAssignment.rows.push({
      id: cuid(10),
      personId: person,
      employmentEndDate: null,
    });
    await change(f, '2099-03-31');
    expect(f.tx.person.rows[0]).toMatchObject({ employmentEndDate: null });
  });
});

it('refuses changes to the own contract data', async () => {
  const f = fixture({}, { personId: actor });
  const attempts = [
    appended(f),
    f.service.changeEndDate(actor, appointment, {
      employmentEndDate: null,
      reason: 'Test',
      expectedUpdatedAt: updatedAt.toISOString(),
    }),
    f.service.create(actor, {
      personId: actor,
      sourceSystem: 'HR',
      externalAppointmentId: null,
      label: 'Library',
      employmentStartDate: payload.effectiveFrom,
      employmentEndDate: null,
      term: payload,
    }),
  ];
  for (const attempt of attempts)
    expect(await refusal(attempt)).toMatchObject({ code: 'OWN_EMPLOYMENT_CHANGE' });
});

describe('setting the opening values of an appointment', () => {
  const values = {
    openingBalanceHours: 12.5,
    openingLeaveYear: 2099,
    openingLeaveDays: 4,
    reason: 'Taken over from the old system',
    expectedUpdatedAt: updatedAt.toISOString(),
  };
  const month = (status: string, organizationUnitId: string | null, exportRuns: Row[] = []) => ({
    organizationUnitId,
    status,
    periodStart: day('2099-01-01'),
    periodEnd: day('2099-01-31'),
    exportRuns,
  });
  const set = (f: ReturnType<typeof fixture>) =>
    f.service.setOpeningValues(actor, appointment, values);

  it('writes them with the reason while no month of the appointment is closed', async () => {
    const f = fixture({ periods: [month('REVIEW', unit), month('CLOSED', otherUnit)] });
    // The database answers decimals, not the numbers that were written.
    f.tx.employmentAssignment.update.mockImplementation(async ({ data }) => {
      const row = Object.assign(f.tx.employmentAssignment.rows[0] as Row, data);
      return {
        ...row,
        openingBalanceHours: new Prisma.Decimal(12.5),
        openingLeaveDays: new Prisma.Decimal(4),
      };
    });
    await expect(set(f)).resolves.toMatchObject({ openingBalanceHours: 12.5, openingLeaveDays: 4 });
    expect(f.tx.employmentAssignment.rows[0]).toMatchObject({
      openingBalanceHours: 12.5,
      openingLeaveYear: 2099,
      openingLeaveDays: 4,
    });
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'EMPLOYMENT_OPENING_VALUES_CHANGED',
        before: { openingBalanceHours: null, openingLeaveYear: null, openingLeaveDays: null },
        reason: values.reason,
      }),
      f.tx,
    );
  });

  it.each([
    ['closed', month('CLOSED', unit)],
    ['exported for everyone', month('EXPORTED', null)],
    ['in a correction round', month('REVIEW', unit, [{ id: 'run' }])],
  ])('refuses once a month was %s', async (_name, period) => {
    const f = fixture({ periods: [period] });
    await expect(refusal(set(f))).resolves.toMatchObject({ code: 'OPENING_VALUES_LOCKED' });
    expect(f.tx.employmentAssignment.update).not.toHaveBeenCalled();
  });

  it('refuses a stale view and the own appointment', async () => {
    const stale = fixture({}, { updatedAt: new Date('2099-02-01T00:00:00.000Z') });
    await expect(refusal(set(stale))).resolves.toMatchObject({ code: 'EMPLOYMENT_CHANGED' });
    await expect(set(fixture({}, { personId: actor }))).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('exempting a running term from time recording', () => {
  const reason = 'Professors do not record working time';
  const account = { id: cuid(40), periodStart: day('2098-12-01'), periodEnd: day('2098-12-31') };
  const december = (status: string, exportRuns: Row[] = []) => ({
    organizationUnitId: unit,
    status,
    periodStart: day('2098-12-01'),
    periodEnd: day('2098-12-31'),
    exportRuns,
  });
  const exempt = (f: ReturnType<typeof fixture>) =>
    f.service.exemptFromRecording(actor, cuid(20), { reason });

  it('switches recording off although months were closed without this appointment', async () => {
    const f = fixture({ periods: [december('EXPORTED')] });
    await expect(exempt(f)).resolves.toMatchObject({ recordsTime: false });
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'EMPLOYMENT_TERM_EXEMPTED_FROM_RECORDING',
        before: { recordsTime: true },
        reason,
      }),
      f.tx,
    );
  });

  it.each([
    ['approved', december('CLOSED')],
    ['in a correction round', december('REVIEW', [{ id: 'run' }])],
  ])('refuses when a month with its account was %s', async (_name, period) => {
    const f = fixture({ accounts: [account], periods: [period] });
    await expect(refusal(exempt(f))).resolves.toMatchObject({
      code: 'TERM_RECORDED_IN_CLOSED_MONTH',
    });
    expect(f.tx.employmentTerm.update).not.toHaveBeenCalled();
  });

  it('allows it while the month with its account is still open', async () => {
    const f = fixture({ accounts: [account], periods: [december('REVIEW')] });
    await expect(exempt(f)).resolves.toMatchObject({ recordsTime: false });
  });

  it('refuses a past term and the own appointment', async () => {
    const past = fixture({ terms: [term({ effectiveTo: day('2099-01-01') })] });
    await expect(exempt(past)).rejects.toMatchObject({ status: 400 });
    await expect(exempt(fixture({}, { personId: actor }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
