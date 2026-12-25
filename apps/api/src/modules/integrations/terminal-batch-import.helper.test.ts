import { NotFoundException } from '@nestjs/common';
import { BookingSource, Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { ClosingLockHelper } from '../../platform/transactions/closing-lock.helper.js';
import { AssignmentHelper } from '../people/public.js';
import { importTerminalBatch } from './terminal-batch-import.helper.js';

const ids = {
  actor: 'c00000000000000000000001',
  person: 'c00000000000000000000002',
  assignment: 'c00000000000000000000003',
  timeType: 'c00000000000000000000004',
  organizationUnit: 'c00000000000000000000005',
  otherPerson: 'c00000000000000000000006',
  otherAssignment: 'c00000000000000000000007',
};

const record = {
  personId: ids.person,
  timeTypeCode: 'WORK',
  startTime: '2026-08-04T08:00:00.000Z',
  endTime: '2026-08-04T09:00:00.000Z',
};

type Row = Record<string, unknown>;
type Booking = Row & { id: string; startTime: Date; endTime: Date | null };

function assignmentRow(id: string, personId: string, dates: Row = {}) {
  return { id, personId, employmentStartDate: null, employmentEndDate: null, ...dates };
}

function termRow(assignmentId: string, values: Row = {}) {
  return {
    id: `term-${assignmentId}`,
    assignmentId,
    effectiveFrom: null,
    effectiveTo: null,
    organizationUnitId: ids.organizationUnit,
    supervisorId: null,
    workingDays: [1, 2, 3, 4, 5],
    ...values,
  };
}

function storedBooking(startTime: string, endTime: string | null, values: Row = {}): Booking {
  return {
    id: `stored-${startTime}`,
    personId: ids.person,
    assignmentId: ids.assignment,
    timeTypeId: ids.timeType,
    source: BookingSource.IMPORT,
    startTime: new Date(startTime),
    endTime: endTime ? new Date(endTime) : null,
    ...values,
  };
}

function absence(
  startDate: string,
  endDate: string,
  type = 'ANNUAL_LEAVE',
  assignmentId = ids.assignment,
) {
  return {
    personId: ids.person,
    assignmentId,
    type,
    startDate: new Date(`${startDate}T00:00:00.000Z`),
    endDate: new Date(`${endDate}T00:00:00.000Z`),
  };
}

/** Keeps bookings and the receipt between imports, so a file can be sent twice. */
function setup(
  initial: {
    bookings?: Booking[];
    absences?: Row[];
    assignments?: Row[];
    terms?: Row[];
    deployments?: Row[];
    timeTypes?: Row[];
  } = {},
) {
  const state = {
    bookings: initial.bookings ?? [],
    people: [
      { id: ids.person, externalId: 'E17' },
      { id: ids.otherPerson, externalId: 'E18' },
    ],
    assignments: initial.assignments ?? [
      assignmentRow(ids.assignment, ids.person),
      assignmentRow(ids.otherAssignment, ids.otherPerson),
    ],
    terms: initial.terms ?? [termRow(ids.assignment), termRow(ids.otherAssignment)],
    timeTypes: initial.timeTypes ?? [{ id: ids.timeType, code: 'WORK', isActive: true }],
    closingPeriods: [] as Row[],
    device: { id: 'device-1', isActive: true } as Row | null,
    batch: null as Row | null,
    events: [] as Row[],
    corrections: [] as Row[],
  };
  let nextId = 0;
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    person: { findMany: vi.fn(async () => state.people) },
    employmentAssignment: { findMany: vi.fn(async () => state.assignments) },
    employmentTerm: { findMany: vi.fn(async () => state.terms) },
    closingPeriod: { findMany: vi.fn(async () => state.closingPeriods) },
    terminalSyncBatch: {
      findUnique: vi.fn(async ({ where }: { where: { terminalId_ingestionChecksum: Row } }) =>
        state.batch?.ingestionChecksum === where.terminalId_ingestionChecksum.ingestionChecksum
          ? state.batch
          : null,
      ),
      create: vi.fn(async ({ data }: { data: Row }) => (state.batch = { id: 'batch-1', ...data })),
      update: vi.fn(async ({ data }: { data: Row }) => (state.batch = { ...state.batch, ...data })),
    },
    terminalDevice: { findUnique: vi.fn(async () => state.device) },
    timeType: { findMany: vi.fn(async () => state.timeTypes) },
    auditEntry: {
      findMany: vi.fn(async ({ where }: { where: { action: string | { in: string[] } } }) => {
        const actions = typeof where.action === 'string' ? [where.action] : where.action.in;
        return state.corrections.filter((entry) =>
          actions.includes(String(entry['action'] ?? 'BOOKING_UPDATED')),
        );
      }),
    },
    absence: { findMany: vi.fn(async (_args: Row) => initial.absences ?? []) },
    onCallDeployment: { findMany: vi.fn(async () => initial.deployments ?? []) },
    booking: {
      findMany: vi.fn(async (_args: Row) => [...state.bookings]),
      createManyAndReturn: vi.fn(async ({ data }: { data: Row[] }) => {
        const created = data.map((row) => ({ id: `new-${(nextId += 1)}`, ...row }) as Booking);
        state.bookings.push(...created);
        return created;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
        state.bookings = state.bookings.map((row) =>
          row.id === where.id ? { ...row, ...data } : row,
        );
      }),
    },
  };
  const auditHelper = { appendAudit: vi.fn(async (_entry: Row) => undefined) };
  const eventOutboxHelper = {
    enqueueDomainEvents: vi.fn(async (events: Row[]) => void state.events.push(...events)),
  };
  const dependencies = {
    prisma: { $transaction: (run: (client: typeof tx) => unknown) => run(tx) },
    assignmentHelper: new AssignmentHelper({} as never),
    closingLockHelper: new ClosingLockHelper({} as never, auditHelper as never),
    auditHelper,
    eventOutboxHelper,
  } as never;
  const importer = { id: ids.actor, role: Role.HR };
  const send = (...records: object[]) =>
    importTerminalBatch(dependencies, importer, { terminalId: 'terminal-1', records });
  const auditActions = () => auditHelper.appendAudit.mock.calls.map(([entry]) => entry.action);
  return { state, tx, auditHelper, auditActions, send };
}

describe('terminal batch appointment scope', () => {
  it('infers one eligible appointment and announces the booking in the outbox and the audit entry', async () => {
    const { state, auditHelper, send } = setup();

    await expect(send(record)).resolves.toMatchObject({ created: 1, conflictFlags: [] });

    expect(state.bookings).toEqual([
      expect.objectContaining({ assignmentId: ids.assignment, personId: ids.person }),
    ]);
    expect(state.events).toEqual([
      {
        eventType: 'booking.created',
        aggregateType: 'Booking',
        aggregateId: 'new-1',
        payload: {
          personId: ids.person,
          assignmentId: ids.assignment,
          timeTypeCode: 'WORK',
          source: 'IMPORT',
        },
      },
    ]);
    expect(auditHelper.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'TERMINAL_BATCH_IMPORTED',
        after: expect.objectContaining({ createdBookingIds: ['new-1'], repeated: false }),
      }),
      expect.anything(),
    );
  });

  it('reports a record after tomorrow as its own error and imports the others', async () => {
    const { state, send } = setup();
    const start = Date.now() + 3 * 86_400_000;
    const ahead = {
      ...record,
      startTime: new Date(start).toISOString(),
      endTime: new Date(start + 3_600_000).toISOString(),
    };

    await expect(send(ahead, record)).resolves.toMatchObject({
      created: 1,
      conflictFlags: [{ personId: ids.person, type: 'IN_THE_FUTURE' }],
    });
    expect(state.bookings).toHaveLength(1);
  });

  it('preserves person-wide overlap conflicts across appointments', async () => {
    const { tx, send } = setup({
      bookings: [
        storedBooking('2026-08-04T08:30:00.000Z', '2026-08-04T08:45:00.000Z', {
          assignmentId: 'another-assignment',
          timeTypeId: 'other-time-type',
          source: BookingSource.WEB,
        }),
      ],
    });

    await expect(send({ ...record, assignmentId: ids.assignment })).resolves.toMatchObject({
      created: 0,
      conflictFlags: [{ personId: ids.person, type: 'BOOKING_OVERLAP' }],
    });
    expect(tx.booking.createManyAndReturn).not.toHaveBeenCalled();
  });

  const otherRecord = { ...record, personId: ids.otherPerson };
  const boundary = new Date('2026-08-04T08:30:00.000Z');

  it.each([
    [
      'NO_ASSIGNMENT',
      'the appointment has ended',
      {
        assignments: [
          assignmentRow(ids.assignment, ids.person, { employmentEndDate: new Date('2026-07-31') }),
        ],
      },
    ],
    [
      'ASSIGNMENT_REQUIRED',
      'the person has two appointments',
      {
        assignments: [
          assignmentRow(ids.assignment, ids.person),
          assignmentRow('second', ids.person),
        ],
      },
    ],
  ])('flags %s when %s and imports the other records', async (type, _case, rows) => {
    const { send } = setup({
      assignments: [
        ...('assignments' in rows ? rows.assignments : [assignmentRow(ids.assignment, ids.person)]),
        assignmentRow(ids.otherAssignment, ids.otherPerson),
      ],
      terms: [termRow(ids.assignment), termRow('second'), termRow(ids.otherAssignment)],
    });

    await expect(send(record, otherRecord)).resolves.toMatchObject({
      created: 1,
      conflictFlags: [{ personId: ids.person, startTime: record.startTime, type }],
    });
  });

  it('books a punch over a change of unit under the terms at its start', async () => {
    const { send } = setup({
      assignments: [
        assignmentRow(ids.assignment, ids.person),
        assignmentRow(ids.otherAssignment, ids.otherPerson),
      ],
      terms: [
        termRow(ids.assignment, { effectiveTo: boundary }),
        termRow(ids.assignment, {
          id: 'later',
          effectiveFrom: boundary,
          organizationUnitId: 'ou-2',
        }),
        termRow(ids.otherAssignment),
      ],
    });

    await expect(send(record, otherRecord)).resolves.toMatchObject({
      created: 2,
      conflictFlags: [],
    });
  });

  it('identifies people by staff number and names the unknown ones', async () => {
    const { state, send } = setup();
    const { personId: _personId, ...punch } = record;

    await expect(
      send({ ...punch, personExternalId: 'E17' }, { ...punch, personExternalId: 'E99' }),
    ).resolves.toMatchObject({
      created: 1,
      conflictFlags: [{ personId: null, personExternalId: 'E99', type: 'UNKNOWN_PERSON' }],
    });
    expect(state.bookings).toEqual([expect.objectContaining({ personId: ids.person })]);
  });

  it('counts one punch sent by staff number and by internal id once', async () => {
    const { personId: _personId, ...punch } = record;
    await expect(
      setup().send(record, { ...punch, personExternalId: 'E17' }),
    ).resolves.toMatchObject({ created: 1, duplicates: 1 });
  });

  it('refuses a record with both or neither person reference', () => {
    const { send } = setup();
    const { personId: _personId, ...punch } = record;
    expect(() => send(punch)).toThrow(/either personId or personExternalId/iu);
    expect(() => send({ ...record, personExternalId: 'E17' })).toThrow(/either personId/iu);
  });

  it('fails the batch with a retryable conflict when an appointment changes before the locks', async () => {
    const { tx, send } = setup();
    tx.employmentTerm.findMany.mockResolvedValueOnce([
      termRow(ids.assignment, { organizationUnitId: 'former-unit' }),
    ]);

    await expect(send(record)).rejects.toMatchObject({
      response: { code: 'ASSIGNMENT_CHANGED', retryable: true },
    });
    expect(tx.booking.createManyAndReturn).not.toHaveBeenCalled();
  });

  it('fails the batch with a retryable conflict while a person is being written', async () => {
    const { tx, send } = setup();
    // The first lock is the batch itself, the second one covers the people.
    tx.$queryRaw
      .mockResolvedValueOnce([{ acquired: true }])
      .mockResolvedValueOnce([{ acquired: false }]);

    await expect(send(record)).rejects.toMatchObject({
      response: { code: 'PERSON_WRITE_IN_PROGRESS', retryable: true },
    });
  });

  it('needs the same number of statements for 1,000 records as for one', async () => {
    const statements = async (count: number) => {
      const { tx, send } = setup();
      const punches = Array.from({ length: count }, (_, index) => {
        const start = Date.parse('2026-01-01T08:00:00.000Z') + index * 3_600_000;
        return {
          ...record,
          personId: index % 2 ? ids.person : ids.otherPerson,
          startTime: new Date(start).toISOString(),
          endTime: new Date(start + 1_800_000).toISOString(),
        };
      });
      await expect(send(...punches)).resolves.toMatchObject({ created: count });
      return Object.values(tx)
        .flatMap((model) => (typeof model === 'function' ? [model] : Object.values(model)))
        .reduce((sum, call) => sum + vi.mocked(call).mock.calls.length, 0);
    };

    expect(await statements(1_000)).toBe(await statements(1));
  });
});

describe('terminal batch repetition', () => {
  it('replays the stored result of a file without skipped records', async () => {
    const { tx, send } = setup();
    await send(record);
    await expect(send(record)).resolves.toMatchObject({ created: 0, duplicates: 1 });

    expect(tx.booking.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(tx.terminalSyncBatch.update).not.toHaveBeenCalled();
  });

  it('imports skipped records when the same file is sent again after the cause is fixed', async () => {
    const { state, tx, auditActions, send } = setup();
    const pause = {
      ...record,
      timeTypeCode: 'PAUSE',
      startTime: '2026-08-04T09:00:00.000Z',
      endTime: '2026-08-04T09:30:00.000Z',
    };
    await expect(send(record, pause)).resolves.toMatchObject({
      created: 1,
      unknownTimeTypes: [{ personId: ids.person, timeTypeCode: 'PAUSE' }],
    });

    state.timeTypes.push({ id: 'pause-type', code: 'PAUSE', isActive: true });
    await expect(send(record, pause)).resolves.toMatchObject({
      created: 1,
      duplicates: 1,
      unknownTimeTypes: [],
    });
    expect(tx.terminalSyncBatch.create).toHaveBeenCalledTimes(1);
    expect(state.batch?.resultPayload).toMatchObject({ unknownTimeTypes: [] });
    expect(auditActions()).toEqual(['TERMINAL_BATCH_IMPORTED', 'TERMINAL_BATCH_IMPORTED']);
  });

  it('imports the new month of a cumulative file and flags only new records of the locked one', async () => {
    const { state, auditHelper, send } = setup({
      bookings: [storedBooking('2026-07-30T08:00:00.000Z', '2026-07-30T09:00:00.000Z')],
    });
    state.closingPeriods = [
      {
        id: 'july',
        organizationUnitId: null,
        status: 'CLOSED',
        periodStart: new Date('2026-06-30T22:00:00.000Z'),
        periodEnd: new Date('2026-07-31T21:59:59.999Z'),
      },
    ];
    const july = (day: string) => ({
      ...record,
      startTime: `2026-07-${day}T08:00:00.000Z`,
      endTime: `2026-07-${day}T09:00:00.000Z`,
    });

    await expect(send(july('30'), july('31'), record)).resolves.toMatchObject({
      created: 1,
      duplicates: 1,
      conflictFlags: [{ startTime: july('31').startTime, type: 'CLOSING_LOCKED' }],
    });
    expect(auditHelper.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'CLOSING_LOCK_BLOCKED',
        after: expect.objectContaining({ closingPeriodId: 'july' }),
      }),
      expect.anything(),
    );
  });
});

describe('terminal batch after an approved correction', () => {
  const afternoon = {
    startTime: new Date('2026-08-04T13:00:00.000Z'),
    endTime: new Date('2026-08-04T17:00:00.000Z'),
  };

  /** Changes the first booking in place and leaves the audit entry of the correction. */
  function correct(state: ReturnType<typeof setup>['state'], values: Partial<Booking>) {
    const [booking, ...others] = state.bookings;
    if (!booking) throw new Error('No booking to correct.');
    state.corrections.push({
      entityId: booking.id,
      before: {
        timeTypeId: booking.timeTypeId,
        startTime: booking.startTime.toISOString(),
        endTime: booking.endTime?.toISOString() ?? null,
      },
    });
    state.bookings = [{ ...booking, ...values }, ...others];
  }

  it('retries only the skipped records of a file, so a corrected punch is not booked again', async () => {
    const { state, send } = setup();
    const { personId: _personId, ...punch } = record;
    const unknown = { ...punch, personExternalId: 'E99' };
    await send(record, unknown);
    correct(state, afternoon);
    // Without the audit entry only the stored result can tell.
    state.corrections = [];
    state.people.push({ id: 'new-person', externalId: 'E99' });
    state.assignments.push(assignmentRow('new-assignment', 'new-person'));
    state.terms.push(termRow('new-assignment'));

    await expect(send(record, unknown)).resolves.toMatchObject({
      created: 1,
      duplicates: 1,
      conflictFlags: [],
    });
    expect(state.bookings.map(({ personId }) => personId)).toEqual([ids.person, 'new-person']);
  });

  it.each([
    ['moved', afternoon],
    ['extended', { endTime: new Date('2026-08-04T10:00:00.000Z') }],
    ['given another time type', { timeTypeId: 'pause-type' }],
  ])('recognises a punch that was %s when another file contains it', async (_case, values) => {
    const { state, send } = setup();
    await send(record);
    correct(state, values);

    const nextDay = {
      ...record,
      startTime: '2026-08-05T08:00:00.000Z',
      endTime: '2026-08-05T09:00:00.000Z',
    };
    await expect(send(record, nextDay)).resolves.toMatchObject({
      created: 1,
      duplicates: 1,
      conflictFlags: [],
    });
    expect(state.bookings).toHaveLength(2);
  });

  it.each([
    ['changed', false],
    ['cancelled', true],
  ])('recognises a punch that was %s after the month was closed', async (_case, cancelled) => {
    const { state, send } = setup();
    await send(record);
    correct(state, afternoon);
    state.corrections = state.corrections.map((entry) => ({
      ...entry,
      action: 'POST_CLOSE_CORRECTION_APPLIED',
      after: { personId: ids.person, ...(cancelled ? { cancelled } : {}) },
    }));
    if (cancelled) state.bookings = [];

    const nextDay = {
      ...record,
      startTime: '2026-08-05T08:00:00.000Z',
      endTime: '2026-08-05T09:00:00.000Z',
    };
    await expect(send(record, nextDay)).resolves.toMatchObject({
      created: 1,
      duplicates: 1,
      conflictFlags: [],
    });
  });
});

describe('terminal batch open punches', () => {
  const open = { ...record, startTime: '2026-08-04T06:00:00.000Z', endTime: undefined };
  const finished = { ...open, endTime: '2026-08-04T14:00:00.000Z' };

  it('completes the open booking with the record that brings its end', async () => {
    const { state, auditActions, send } = setup();
    await send(open);
    await expect(send(finished)).resolves.toMatchObject({
      created: 0,
      completed: 1,
      conflictFlags: [],
    });

    expect(state.bookings).toEqual([
      expect.objectContaining({ id: 'new-1', endTime: new Date(finished.endTime) }),
    ]);
    expect(auditActions()).toContain('BOOKING_ENDED');
    expect(state.events.map(({ eventType }) => eventType)).toEqual([
      'booking.created',
      'booking.ended',
    ]);
  });

  it('completes it on its own appointment even when the person has several', async () => {
    const { send } = setup({
      bookings: [storedBooking(open.startTime, null)],
      assignments: [assignmentRow(ids.assignment, ids.person), assignmentRow('second', ids.person)],
    });
    await expect(send(finished)).resolves.toMatchObject({ completed: 1, conflictFlags: [] });
  });

  it('completes an open booking once and flags a second end for the same start', async () => {
    const { state, auditHelper, send } = setup({ bookings: [storedBooking(open.startTime, null)] });
    const earlier = { ...open, endTime: '2026-08-04T10:00:00.000Z' };

    await expect(send(finished, earlier)).resolves.toMatchObject({
      completed: 1,
      conflictFlags: [{ startTime: open.startTime, type: 'BOOKING_OVERLAP' }],
    });
    expect(state.bookings).toEqual([
      expect.objectContaining({ endTime: new Date(earlier.endTime) }),
    ]);
    const ends = auditHelper.appendAudit.mock.calls
      .map(([entry]) => entry)
      .filter(({ action }) => action === 'BOOKING_ENDED');
    expect(ends).toEqual([
      expect.objectContaining({
        before: { endTime: null },
        after: expect.objectContaining({ endTime: earlier.endTime }),
      }),
    ]);
  });

  it('treats an open record of a finished booking as a duplicate', async () => {
    const { send } = setup({ bookings: [storedBooking(open.startTime, finished.endTime)] });
    await expect(send(open)).resolves.toMatchObject({
      created: 0,
      duplicates: 1,
      conflictFlags: [],
    });
  });

  it('prefers the finished record within one file', async () => {
    const { state, send } = setup();
    await expect(send(open, finished)).resolves.toMatchObject({ created: 1, duplicates: 1 });
    expect(state.bookings).toEqual([
      expect.objectContaining({ endTime: new Date(finished.endTime) }),
    ]);
  });

  it('does not let a forgotten open punch block the next day', async () => {
    const { send } = setup({ bookings: [storedBooking('2026-08-03T06:00:00.000Z', null)] });
    await expect(send(finished)).resolves.toMatchObject({ created: 1, conflictFlags: [] });
  });

  it('keeps an open web booking and flags the punch that overlaps it', async () => {
    const { tx, send } = setup({
      bookings: [storedBooking(open.startTime, null, { source: BookingSource.WEB })],
    });
    await expect(send(finished)).resolves.toMatchObject({
      completed: 0,
      conflictFlags: [{ type: 'BOOKING_OVERLAP' }],
    });
    expect(tx.booking.update).not.toHaveBeenCalled();
  });
});

describe('terminal batch absences', () => {
  const punch = (startTime: string, endTime?: string) => ({ ...record, startTime, endTime });

  it.each([
    ['00:30 to 06:00 on the day after', '2026-08-11T22:30:00Z', '2026-08-12T04:00:00Z', false],
    ['00:30 to 01:30 on the first day', '2026-08-09T22:30:00Z', '2026-08-09T23:30:00Z', true],
    ['up to midnight before the first day', '2026-08-09T18:00:00Z', '2026-08-09T22:00:00Z', false],
    ['past midnight into the first day', '2026-08-09T18:00:00Z', '2026-08-10T00:00:00Z', true],
    ['an open punch on the last day', '2026-08-11T06:00:00Z', undefined, true],
    ['an open punch the evening before', '2026-08-09T20:00:00Z', undefined, false],
  ])(
    'compares leave from 10 to 11 August with %s in Berlin time',
    async (_case, start, end, flagged) => {
      const { send } = setup({ absences: [absence('2026-08-10', '2026-08-11')] });
      await expect(send(punch(start, end))).resolves.toMatchObject({
        created: flagged ? 0 : 1,
        conflictFlags: flagged ? [{ type: 'ABSENCE_CONFLICT' }] : [],
      });
    },
  );

  it.each([
    ['2026-10-25T22:30:00Z', true],
    ['2026-10-25T23:00:00Z', false],
  ])('ends leave on the day of the clock change with that day (%s)', async (start, flagged) => {
    const { send } = setup({ absences: [absence('2026-10-25', '2026-10-25')] });
    await expect(send(punch(start))).resolves.toMatchObject({ created: flagged ? 0 : 1 });
  });

  it('looks for absences one day further than the punches reach', async () => {
    const { tx, send } = setup();
    await send(punch('2026-08-09T22:30:00Z', '2026-08-09T23:30:00Z'));
    expect(tx.absence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          startDate: { lt: new Date('2026-08-10T23:30:00Z') },
          endDate: { gt: new Date('2026-08-07T22:30:00Z') },
        }),
      }),
    );
  });

  it('imports a punch on a business trip and points it out', async () => {
    const { send } = setup({ absences: [absence('2026-08-04', '2026-08-04', 'TRAVEL')] });
    await expect(send(record)).resolves.toMatchObject({
      created: 1,
      conflictFlags: [],
      absenceNotices: [
        { personId: ids.person, startTime: record.startTime, absenceType: 'TRAVEL' },
      ],
    });
  });
});

describe('terminal batch device handling', () => {
  it.each([null, { id: 'device-1', isActive: false }])('refuses device %o', async (device) => {
    const { state, tx, send } = setup();
    state.device = device;
    await expect(send(record)).rejects.toBeInstanceOf(NotFoundException);
    await expect(send(record)).rejects.toMatchObject({
      response: { code: 'TERMINAL_NOT_REGISTERED' },
    });
    expect(tx.booking.createManyAndReturn).not.toHaveBeenCalled();
  });
});

describe('terminal punches on days with an absence or a call-out', () => {
  const second = 'c00000000000000000000008';
  const twoAppointments = {
    assignments: [assignmentRow(ids.assignment, ids.person), assignmentRow(second, ids.person)],
    terms: [termRow(ids.assignment), termRow(second)],
  };

  it('books work in one appointment while leave is approved for another', async () => {
    const { send } = setup({
      ...twoAppointments,
      absences: [absence('2026-08-03', '2026-08-07')],
    });

    await expect(send({ ...record, assignmentId: second })).resolves.toMatchObject({
      created: 1,
      conflictFlags: [],
    });
  });

  it('keeps sickness of one appointment in force for the other', async () => {
    const { send } = setup({
      ...twoAppointments,
      absences: [absence('2026-08-04', '2026-08-04', 'PARENTAL')],
    });

    await expect(send({ ...record, assignmentId: second })).resolves.toMatchObject({
      created: 0,
      conflictFlags: [{ type: 'ABSENCE_CONFLICT' }],
    });
  });

  it('stores the hours worked before going home sick and reports them', async () => {
    const { send } = setup({ absences: [absence('2026-08-04', '2026-08-04', 'SICK')] });

    await expect(send(record)).resolves.toMatchObject({
      created: 1,
      conflictFlags: [],
      absenceNotices: [{ absenceType: 'SICK' }],
    });
  });

  it('names a punch that a recorded call-out already covers', async () => {
    const { send } = setup({
      bookings: [
        storedBooking('2026-08-04T07:30:00.000Z', '2026-08-04T10:00:00.000Z', {
          timeTypeId: 'deployment',
          source: BookingSource.MANUAL,
        }),
      ],
      deployments: [
        {
          personId: ids.person,
          startTime: new Date('2026-08-04T07:30:00.000Z'),
          endTime: new Date('2026-08-04T10:00:00.000Z'),
        },
      ],
    });

    await expect(send(record)).resolves.toMatchObject({
      created: 0,
      conflictFlags: [{ type: 'COVERED_BY_DEPLOYMENT' }],
    });
  });

  it('does not book a new punch with a switched-off time type', async () => {
    const { send } = setup({
      timeTypes: [{ id: ids.timeType, code: 'WORK', isActive: false }],
    });

    await expect(send(record)).resolves.toMatchObject({
      created: 0,
      unknownTimeTypes: [{ timeTypeCode: 'WORK' }],
    });
  });
});
