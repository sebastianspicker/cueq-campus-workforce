/** A stand-in database and collaborators for the roster service tests. */
import { vi, type Mock } from 'vitest';
import { RosterAssignmentHelper } from '../roster-assignment.helper.js';
import { RosterDomainService } from '../roster-domain.service.js';
import { RosterQueryHelper } from '../roster-query.helper.js';
import { RosterShiftHelper } from '../roster-shift.helper.js';

/** vi.fn with a type that can be named, as the exported world needs. */
const mock = (implementation?: (...args: any[]) => unknown): Mock => vi.fn(implementation);

export const id = (name: string) => `c${name.padStart(23, '0')}`;
export const unit = id('unit');
const limits = { dailyMaxMinutes: 600, minRestMinutes: 660 };
export const reason = 'Colleague is sick, replacement needed.';
export const planner = { role: 'SHIFT_PLANNER' } as never;

export function assignmentRow(personId: string, rowId = `row-${personId}`) {
  return {
    id: id(rowId),
    personId,
    assignmentId: `appointment-${personId}`,
    person: { firstName: 'Ada', lastName: personId },
  };
}

export function shiftRow(
  rowId: string,
  start: string,
  end: string,
  assignments: Array<ReturnType<typeof assignmentRow>> = [],
) {
  return {
    id: id(rowId),
    rosterId: id('roster'),
    startTime: new Date(start),
    endTime: new Date(end),
    shiftType: 'EARLY',
    minStaffing: 1,
    assignments,
    _count: { bookings: 0 },
    createdAt: new Date(start),
    updatedAt: new Date(start),
  };
}

export function rosterRow(
  status: string,
  shifts: Array<ReturnType<typeof shiftRow>> = [],
): {
  id: string;
  organizationUnitId: string;
  organizationUnit: { name: string };
  periodStart: Date;
  periodEnd: Date;
  status: string;
  publishedAt: Date | null;
  shifts: Array<ReturnType<typeof shiftRow>>;
} {
  return {
    id: id('roster'),
    organizationUnitId: unit,
    organizationUnit: { name: 'Gate' },
    periodStart: new Date('2099-03-01T00:00:00.000Z'),
    periodEnd: new Date('2099-04-01T00:00:00.000Z'),
    status,
    publishedAt: null,
    shifts,
  };
}

export function world(roster = rosterRow('DRAFT'), actorUnit = unit) {
  const shiftOf = (shiftId: unknown) => {
    const shift = roster.shifts.find((entry) => entry.id === shiftId);
    return shift ? { ...shift, roster } : null;
  };
  const rowOf = (rowId: unknown) => {
    for (const shift of roster.shifts) {
      const row = shift.assignments.find((entry) => entry.id === rowId);
      if (row) return { ...row, shift: { ...shift, roster } };
    }
    return null;
  };
  const db = {
    $queryRaw: mock().mockResolvedValue([{ acquired: true }]),
    roster: {
      findUnique: mock().mockResolvedValue(roster),
      findFirst: mock().mockResolvedValue(null),
      findMany: mock().mockResolvedValue([]),
      create: mock(),
      update: mock(async () => ({ ...roster, status: 'PUBLISHED', publishedAt: new Date() })),
      delete: mock(),
    },
    shift: {
      findFirst: mock(async ({ where }) => shiftOf(where.id)),
      create: mock(async ({ data }) => ({ ...data, id: id('new'), assignments: [] })),
      update: mock(),
      delete: mock(),
      deleteMany: mock(),
    },
    shiftAssignment: {
      findFirst: mock(async ({ where }) => (where.id ? rowOf(where.id) : null)),
      findMany: mock().mockResolvedValue([]),
      create: mock(async ({ data }) => ({
        ...data,
        id: id('created'),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      delete: mock(),
      deleteMany: mock(),
    },
    absence: { findMany: mock().mockResolvedValue([]) },
    workflowInstance: { findMany: mock().mockResolvedValue([]) },
    onCallDeployment: { findMany: mock().mockResolvedValue([]) },
    booking: { findMany: mock().mockResolvedValue([]), findFirst: mock().mockResolvedValue(null) },
    person: {
      findUnique: mock(async ({ where }) => ({ id: where.id, firstName: 'Bo', lastName: 'New' })),
      findMany: mock().mockResolvedValue([]),
    },
  };
  const prisma = {
    ...db,
    $transaction: mock(async (run: (tx: typeof db) => unknown) => run(db)),
  };
  const employment = (personId: string) => ({
    assignment: { id: `appointment-${personId}` },
    organizationUnitId: unit,
  });
  const appointments = {
    resolveInterval: mock(async (personId: string) => employment(personId)),
    resolveIntervals: mock(async (intervals: Array<{ personId: string }>) =>
      intervals.map(({ personId }) => employment(personId)),
    ),
    assertUnchanged: mock(async (_tx, expected) => expected),
  };
  const persons = {
    personForUser: mock().mockResolvedValue({ id: id('actor'), organizationUnitId: actorUnit }),
  };
  const audit = { appendAudit: mock() };
  const closing = {
    assertClosingPeriodUnlockedForRange: mock(),
    assertClosingPeriodUnlockedForRangeInTransaction: mock(),
    rethrowWithDurableClosingAudit: mock((error: unknown) => {
      throw error;
    }),
  };
  const thresholds = {
    getThresholdsAt: mock().mockResolvedValue(limits),
    thresholdsByInstant: mock().mockResolvedValue(() => limits),
  };
  const notifications = { append: mock() };
  const shifts = new RosterShiftHelper(
    prisma as never,
    persons as never,
    appointments as never,
    audit as never,
    closing as never,
    thresholds as never,
    notifications,
  );
  const assignments = new RosterAssignmentHelper(
    prisma as never,
    persons as never,
    appointments as never,
    audit as never,
    closing as never,
    shifts,
    thresholds as never,
    notifications,
  );
  const service = new RosterDomainService(
    prisma as never,
    persons as never,
    appointments as never,
    audit as never,
    closing as never,
    shifts,
    assignments,
    new RosterQueryHelper(prisma as never),
    thresholds as never,
    notifications,
  );
  return { db, service, appointments, audit, closing, notifications };
}
