/** A stand-in database and collaborators for the on-call service tests. */
import { vi, type Mock } from 'vitest';
import { OncallDomainService } from '../oncall-domain.service.js';

/** vi.fn with a type that can be named, as the exported world needs. */
const mock = (implementation?: (...args: any[]) => unknown): Mock => vi.fn(implementation);

export const id = (name: string) => `c${name.padStart(23, '0')}`;
export const unit = id('unit');
export const person = id('person');
export const appointment = id('appointment');
export const rotationId = id('rotation');

export const planner = { role: 'SHIFT_PLANNER' } as never;
export const hr = { role: 'HR' } as never;
export const employee = { role: 'EMPLOYEE' } as never;

export const rotationRow = (start: string, end: string) => ({
  id: rotationId,
  personId: person,
  assignmentId: appointment,
  organizationUnitId: unit,
  startTime: new Date(start),
  endTime: new Date(end),
  rotationType: 'WEEKLY',
  note: null,
});

export const bookingRow = (
  start: string,
  end: string | null,
  category = 'WORK',
  assignmentId = appointment,
) => ({
  id: id(`booking${start.slice(11, 13)}`),
  personId: person,
  assignmentId,
  timeTypeId: `type-${category}`,
  timeType: { category, code: category },
  startTime: new Date(start),
  endTime: end ? new Date(end) : null,
  source: 'IMPORT',
});

export function world(
  rotation = rotationRow('2099-03-01T00:00:00Z', '2099-03-08T00:00:00Z'),
  actor = { id: id('actor'), organizationUnitId: unit },
) {
  const db = {
    $queryRaw: mock().mockResolvedValue([{ acquired: true }]),
    onCallRotation: {
      findUnique: mock().mockResolvedValue(rotation),
      findFirst: mock().mockResolvedValue(null),
      create: mock(async ({ data }) => ({ id: rotationId, ...data })),
      update: mock(async ({ data }) => ({
        ...rotation,
        ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
      })),
      delete: mock(),
    },
    onCallDeployment: {
      findFirst: mock().mockResolvedValue(null),
      findMany: mock().mockResolvedValue([]),
      create: mock(async ({ data }) => ({ id: id('deployment'), ...data })),
      findUnique: mock().mockResolvedValue(null),
      update: mock(async ({ data }) => ({ id: id('deployment'), ...data })),
      delete: mock(),
    },
    timeType: {
      findFirst: mock().mockResolvedValue({ id: 'type-DEPLOYMENT' }),
      findUnique: mock().mockResolvedValue({ code: 'WORK' }),
    },
    booking: {
      findMany: mock().mockResolvedValue([]),
      create: mock(async ({ data }) => ({ id: id('new'), ...data })),
      update: mock(async ({ data }) => data),
      findFirst: mock().mockResolvedValue(null),
      delete: mock(),
    },
    auditEntry: { findMany: mock().mockResolvedValue([]) },
    projectTimeAllocation: {
      aggregate: mock().mockResolvedValue({ _sum: { minutes: null } }),
      deleteMany: mock(),
    },
    absence: { findMany: mock().mockResolvedValue([]) },
    shiftAssignment: { findMany: mock().mockResolvedValue([]) },
    person: { findMany: mock().mockResolvedValue([]) },
  };
  const resolved = { assignment: { id: appointment }, organizationUnitId: unit };
  const audit = mock();
  const events = mock();
  const notifications = { append: mock() };
  const closing = {
    assertClosingPeriodUnlockedForRange: mock(),
    assertClosingPeriodUnlockedForRangeInTransaction: mock(),
    rethrowWithDurableClosingAudit: mock((error: unknown) => Promise.reject(error)),
  };
  const service = new OncallDomainService(
    { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } as never,
    {
      personForUser: mock().mockResolvedValue(actor),
    } as never,
    {
      resolveInterval: mock().mockResolvedValue(resolved),
      assertUnchanged: mock().mockResolvedValue(resolved),
      selectAssignment: mock().mockResolvedValue({ id: appointment }),
    } as never,
    { appendAudit: audit } as never,
    closing as never,
    { enqueueDomainEvent: events } as never,
    {
      getThresholdsAt: mock().mockResolvedValue({ dailyMaxMinutes: 600, minRestMinutes: 660 }),
    } as never,
    notifications as never,
  );
  const auditActions = () => audit.mock.calls.map(([entry]) => entry.action);
  return { db, service, audit, events, notifications, closing, auditActions };
}
