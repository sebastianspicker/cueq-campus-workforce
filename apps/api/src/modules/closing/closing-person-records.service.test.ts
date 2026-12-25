import { expect, it, vi } from 'vitest';
import { ClosingPersonRecordsService } from './closing-person-records.service.js';

const unitId = 'c000000000000000000000001';
const personId = 'c000000000000000000000100';

function fixture(period: { organizationUnitId: string | null } | null) {
  const prisma = {
    closingPeriod: {
      findUnique: vi.fn().mockResolvedValue(
        period && {
          ...period,
          periodStart: new Date('2026-03-01T00:00:00.000Z'),
          periodEnd: new Date('2026-03-31T23:59:59.000Z'),
        },
      ),
    },
    booking: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'b1',
          assignmentId: 'a1',
          timeTypeId: 't1',
          startTime: new Date('2026-03-02T07:00:00.000Z'),
          endTime: null,
          timeType: { name: 'Arbeit', nameEn: 'Work' },
          assignment: { label: 'Bibliothek' },
        },
      ]),
    },
    absence: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'x1',
          assignmentId: 'a1',
          type: 'SICK',
          status: 'APPROVED',
          startDate: new Date('2026-03-09T00:00:00.000Z'),
          endDate: new Date('2026-03-10T00:00:00.000Z'),
          assignment: { label: 'Bibliothek' },
        },
      ]),
    },
    employmentAssignment: {
      findMany: vi.fn().mockResolvedValue([{ id: 'a1', label: 'Bibliothek' }]),
    },
    person: {
      findMany: vi.fn().mockResolvedValue([{ id: personId, firstName: 'Eva', lastName: 'Muster' }]),
    },
    auditEntry: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const audit = { appendAuditMany: vi.fn() };
  const service = new ClosingPersonRecordsService(
    prisma as never,
    { personForUser: vi.fn().mockResolvedValue({ id: 'hr' }) } as never,
    audit as never,
  );
  return { service, prisma, audit };
}

it('lists what the month holds, with names, and records who looked', async () => {
  const { service, prisma, audit } = fixture({ organizationUnitId: unitId });
  const records = await service.list({} as never, 'p1', personId);
  expect(records.bookings).toEqual([
    {
      id: 'b1',
      assignmentId: 'a1',
      assignmentLabel: 'Bibliothek',
      timeTypeId: 't1',
      timeTypeName: 'Arbeit',
      timeTypeNameEn: 'Work',
      startTime: '2026-03-02T07:00:00.000Z',
      endTime: null,
    },
  ]);
  expect(records.assignments).toEqual([{ id: 'a1', label: 'Bibliothek' }]);
  expect(records.absences[0]).toMatchObject({ startDate: '2026-03-09', endDate: '2026-03-10' });
  const where = prisma.booking.findMany.mock.calls[0]?.[0].where;
  expect(where.startTime).toEqual({ lt: new Date('2026-04-01T00:00:00.000Z') });
  expect(where.assignment.terms.some.organizationUnitId).toBe(unitId);
  expect(audit.appendAuditMany).toHaveBeenCalledWith([
    expect.objectContaining({ actorId: 'hr', entityId: personId, after: { part: 'closing' } }),
  ]);
});

it('finds everybody the month covers, also under terms without a first day', async () => {
  const { service, prisma } = fixture({ organizationUnitId: unitId });
  await expect(service.people('p1')).resolves.toEqual({
    items: [{ id: personId, firstName: 'Eva', lastName: 'Muster' }],
  });
  const covered = prisma.person.findMany.mock.calls[0]?.[0].where.employmentAssignments.some;
  expect(covered.terms.some).toEqual({
    organizationUnitId: unitId,
    AND: [
      {
        OR: [
          { effectiveFrom: null },
          { effectiveFrom: { lt: new Date('2026-04-01T00:00:00.000Z') } },
        ],
      },
      {
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date('2026-03-01T00:00:00.000Z') } }],
      },
    ],
  });
  await service.list({} as never, 'p1', personId);
  expect(prisma.booking.findMany.mock.calls[0]?.[0].where.assignment).toEqual(covered);
});

it('does not narrow a month of the whole university to a unit', async () => {
  const { service, prisma } = fixture({ organizationUnitId: null });
  await service.list({} as never, 'p1', personId);
  expect(prisma.booking.findMany.mock.calls[0]?.[0].where).not.toHaveProperty('assignment');
});

it('answers 404 for an unknown period', async () => {
  await expect(fixture(null).service.list({} as never, 'p1', personId)).rejects.toThrow(
    'not found',
  );
});

it('lists the bookings of a month from Berlin midnight and absences by calendar day', async () => {
  const { service, prisma } = fixture({ organizationUnitId: null });
  prisma.closingPeriod.findUnique.mockResolvedValue({
    organizationUnitId: null,
    periodStart: new Date('2027-07-01T00:00:00.000Z'),
    periodEnd: new Date('2027-07-31T23:59:59.000Z'),
  });
  await service.list({} as never, 'p1', personId);
  const from = new Date('2027-06-30T22:00:00.000Z');
  expect(prisma.booking.findMany.mock.calls[0]?.[0].where).toMatchObject({
    startTime: { lt: new Date('2027-07-31T22:00:00.000Z') },
    OR: [{ endTime: { gt: from } }, { endTime: null, startTime: { gte: from } }],
  });
  expect(prisma.absence.findMany.mock.calls[0]?.[0].where).toMatchObject({
    startDate: { lt: new Date('2027-08-01T00:00:00.000Z') },
    endDate: { gte: new Date('2027-07-01T00:00:00.000Z') },
  });
});
