import { ClosingStatus, TimeTypeCategory } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { calculateClosingChecklistMetrics } from './closing-checklist-metrics.js';

it('assigns open corrections to the period of the corrected booking or requested start', async () => {
  const period = {
    id: 'period-1',
    status: ClosingStatus.OPEN,
    organizationUnitId: null,
    periodStart: new Date('2026-03-01T00:00:00.000Z'),
    periodEnd: new Date('2026-03-31T23:59:59.999Z'),
  };
  const workflowFindMany = vi.fn(async () => [
    // Filed in April for a booking on 28 March: belongs to March.
    {
      id: 'late',
      type: 'BOOKING_CORRECTION',
      assignmentId: 'a1',
      entityId: 'march-booking',
      requestPayload: {},
    },
    // Filed in March for a February booking, keeping February times: not March.
    {
      id: 'february',
      type: 'BOOKING_CORRECTION',
      assignmentId: 'a1',
      entityId: 'c00000000000000000000001',
      requestPayload: {
        bookingId: 'c00000000000000000000001',
        startTime: '2026-02-20T08:00:00.000Z',
      },
    },
    // A February booking moved into March: belongs to March.
    {
      id: 'moved',
      type: 'BOOKING_CORRECTION',
      assignmentId: 'a1',
      entityId: 'c00000000000000000000002',
      requestPayload: {
        bookingId: 'c00000000000000000000002',
        startTime: '2026-03-05T08:00:00.000Z',
      },
    },
    ...(['2026-03-31T21:59:59.000Z', '2026-04-30T21:59:59.000Z'] as const).map((periodEnd) => ({
      id: `overtime-${periodEnd.slice(5, 7)}`,
      type: 'OVERTIME_APPROVAL',
      assignmentId: 'a1',
      entityId: 'a1',
      requestPayload: {
        personId: 'c00000000000000000000003',
        periodStart: `${periodEnd.slice(0, 8)}01T00:00:00.000Z`,
        periodEnd,
        overtimeHours: 4,
        reason: 'Inventur im Lager',
      },
    })),
  ]);
  const db = {
    employmentAssignment: { findMany: async () => [{ id: 'a1', personId: 'p1' }] },
    booking: {
      findMany: async () => [
        {
          id: 'march-booking',
          personId: 'p1',
          assignmentId: 'a1',
          startTime: new Date('2026-03-28T08:00:00.000Z'),
          endTime: new Date('2026-03-28T12:00:00.000Z'),
          timeType: { category: TimeTypeCategory.WORK },
        },
      ],
    },
    absence: { findMany: async () => [] },
    workflowInstance: { findMany: workflowFindMany },
    roster: { findMany: async () => [] },
    timeAccount: { findMany: async () => [] },
    person: { findMany: async () => [] },
    employmentTerm: { findMany: async () => [] },
    $queryRaw: async () => [],
  };

  const getThresholdsAt = vi.fn(async () => ({ dailyMaxMinutes: 600, minRestMinutes: 660 }));
  const { metrics, findings } = await calculateClosingChecklistMetrics(
    db as never,
    period,
    getThresholdsAt,
    {
      reviewForClosing: async () => ({
        missing: [],
        expectsBookings: new Set<string>(),
        expectedDays: new Map<string, string[]>(),
        outsidePlan: [],
      }),
    },
  );

  expect(getThresholdsAt).toHaveBeenCalledWith(period.periodStart);
  expect(metrics.openCorrectionRequests).toBe(2);
  expect(findings.OPEN_CORRECTIONS?.map((finding) => finding.workflowId)).toEqual([
    'late',
    'moved',
  ]);
  expect(metrics.openOvertimeRequests).toBe(1);
  expect(findings.OPEN_OVERTIME?.map((finding) => finding.workflowId)).toEqual(['overtime-03']);
  expect(workflowFindMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.not.objectContaining({ createdAt: expect.anything() }),
    }),
  );
});

type Term = { assignmentId: string; organizationUnitId: string; recordsTime?: boolean };

type World = {
  unit?: string;
  appointments?: string[];
  terms?: Term[];
  bookings?: Array<[assignmentId: string, start: string, end: string | null]>;
  expects?: string[];
  expectedDays?: Record<string, string[]>;
  rosters?: Array<{ status: string; shifts: Array<{ startTime: string; persons: string[] }> }>;
  accounts?: Array<{ assignmentId: string; periodStart: string }>;
  absences?: Array<[status: string, start: string, end: string]>;
};

/** One person `p1` with any number of appointments, in a database that honours the date filters. */
async function closingOf(month: string, world: World) {
  const periodStart = new Date(`${month}-01T00:00:00.000Z`);
  const periodEnd = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0, 23, 59, 59));
  const appointments = world.appointments ?? ['a1'];
  const terms = (world.terms ?? appointments.map((id) => ({ assignmentId: id }) as Term)).map(
    (term) => ({
      effectiveFrom: null,
      effectiveTo: null,
      recordsTime: true,
      ...term,
      organizationUnitId: term.organizationUnitId ?? 'ou-a',
      assignment: { personId: 'p1' },
      holidayCalendar: { id: 'calendar', region: 'DE-NW', holidayDates: [] },
    }),
  );
  const bookings = (world.bookings ?? []).map(([assignmentId, start, end], index) => ({
    id: `b${index}`,
    personId: 'p1',
    assignmentId,
    startTime: new Date(`${start}:00.000Z`),
    endTime: end ? new Date(`${end}:00.000Z`) : null,
    timeType: { category: TimeTypeCategory.WORK },
  }));
  const expected = {
    missing: [],
    expectsBookings: new Set(world.expects ?? appointments),
    expectedDays: new Map(Object.entries(world.expectedDays ?? {})),
    outsidePlan: [],
  };
  const rosters = (world.rosters ?? []).map((roster, index) => ({
    id: `r${index}`,
    organizationUnitId: 'ou-a',
    status: roster.status,
    periodStart: new Date('2026-02-01T00:00:00.000Z'),
    periodEnd: new Date('2026-04-30T00:00:00.000Z'),
    shifts: roster.shifts.map((shift, n) => ({
      id: `s${index}-${n}`,
      startTime: new Date(`${shift.startTime}:00.000Z`),
      endTime: new Date(Date.parse(`${shift.startTime}:00.000Z`) + 8 * 3_600_000),
      shiftType: 'EARLY',
      minStaffing: shift.persons.length,
      assignments: shift.persons.map((personId) => ({ personId })),
    })),
  }));
  type Range = { gte?: Date; lte?: Date };
  const within = (value: Date, range?: Range) =>
    (!range?.gte || value >= range.gte) && (!range?.lte || value <= range.lte);
  const db = {
    employmentAssignment: {
      findMany: async () => appointments.map((id) => ({ id, personId: 'p1' })),
    },
    booking: {
      findMany: async ({ where }: { where: { startTime: Range; OR: [unknown, unknown] } }) => {
        // The roster comparison asks differently; no case here has bookings on a shift.
        if ('lt' in where.startTime) return [];
        const from = (where.OR[1] as { endTime: { gte?: Date } }).endTime.gte;
        return bookings.filter(
          (booking) =>
            within(booking.startTime, where.startTime) &&
            (!booking.endTime || !from || booking.endTime >= from),
        );
      },
    },
    absence: {
      findMany: async ({ where }: { where: { status: string } }) =>
        (world.absences ?? [])
          .filter(([status]) => status === where.status)
          .map(([, start, end]) => ({
            personId: 'p1',
            assignmentId: 'a1',
            type: 'SICK',
            startDate: new Date(`${start}T00:00:00.000Z`),
            endDate: new Date(`${end}T00:00:00.000Z`),
          })),
    },
    workflowInstance: { findMany: async () => [] },
    roster: {
      findMany: async ({
        where,
        include,
      }: {
        where: { status?: { not: string } };
        include: { shifts: { where?: { startTime: Range } } };
      }) =>
        rosters
          .filter((roster) => roster.status !== where.status?.not)
          .map((roster) => ({
            ...roster,
            shifts: roster.shifts.filter((shift) =>
              within(shift.startTime, include.shifts.where?.startTime),
            ),
          })),
    },
    timeAccount: {
      findMany: async () =>
        (world.accounts ?? []).map((account) => ({
          ...account,
          periodStart: new Date(account.periodStart),
        })),
      count: async () => world.accounts?.length ?? 0,
    },
    person: { findMany: async () => [] },
    employmentTerm: { findMany: async () => terms },
    $queryRaw: async () => [],
  };
  return calculateClosingChecklistMetrics(
    db as never,
    {
      id: 'period-1',
      status: ClosingStatus.OPEN,
      organizationUnitId: world.unit ?? null,
      periodStart,
      periodEnd,
    },
    async () => ({ dailyMaxMinutes: 600, minRestMinutes: 660 }),
    { reviewForClosing: async () => expected, listMissingForClosing: async () => [] } as never,
    new Date('2026-06-01T12:00:00.000Z'),
  );
}

const reasons = (findings: Array<{ reason: string }> | undefined) =>
  (findings ?? []).map((finding) => finding.reason);

describe('closing checklist across a month', () => {
  it('reports no missing bookings without a planned target or without time recording', async () => {
    expect((await closingOf('2026-03', { expects: [] })).metrics.missingBookings).toBe(0);
    expect((await closingOf('2026-03', {})).metrics.missingBookings).toBe(1);
  });

  it('judges nothing for an appointment that records no time', async () => {
    const result = await closingOf('2026-03', {
      terms: [{ assignmentId: 'a1', organizationUnitId: 'ou-a', recordsTime: false }],
      expects: [],
      bookings: [['a1', '2026-03-02T05:00', '2026-03-02T20:00']],
      rosters: [
        { status: 'PUBLISHED', shifts: [{ startTime: '2026-03-03T07:00', persons: ['p1'] }] },
      ],
    });
    expect(result.metrics).toMatchObject({ ruleViolations: 0, rosterMismatches: 0 });
  });

  it('reports a short rest across the month edge in the month of the later start', async () => {
    const world: World = {
      bookings: [
        ['a1', '2026-02-28T16:00', '2026-02-28T22:00'],
        ['a1', '2026-03-01T04:00', '2026-03-01T08:00'],
      ],
    };
    const march = await closingOf('2026-03', world);
    expect(reasons(march.findings.RULE_VIOLATIONS)).toEqual(['REST_HOURS_DEFICIT']);
    expect((await closingOf('2026-02', world)).metrics.ruleViolations).toBe(0);
  });

  it('gives a week to the month that has most of its days', async () => {
    // Monday 30 March to Friday 3 April: 5 x 11 h. Its Thursday is 2 April.
    const world: World = {
      bookings: ['03-30', '03-31', '04-01', '04-02', '04-03'].map((day) => [
        'a1',
        `2026-${day}T05:00`,
        `2026-${day}T16:00`,
      ]),
    };
    expect((await closingOf('2026-03', world)).metrics.workingTimeWarnings).toBe(0);
    expect((await closingOf('2026-04', world)).metrics.workingTimeWarnings).toBe(1);
  });

  it('counts and dates the planned days without booking or absence', async () => {
    const result = await closingOf('2026-03', {
      bookings: [['a1', '2026-03-02T07:00', '2026-03-02T11:00']],
      expectedDays: { a1: ['2026-03-02', '2026-03-03', '2026-03-04'] },
    });
    expect(result.metrics).toMatchObject({ uncoveredDays: 2, missingBookings: 0 });
    expect(result.findings.UNCOVERED_DAYS?.map((finding) => finding.day)).toEqual([
      '2026-03-03',
      '2026-03-04',
    ]);
  });

  it('dates a violation and gives its times', async () => {
    const result = await closingOf('2026-03', {
      bookings: [['a1', '2026-03-02T07:00', '2026-03-02T15:00']],
    });
    expect(result.findings.RULE_VIOLATIONS).toEqual([
      expect.objectContaining({
        reason: 'BREAK_DEFICIT',
        day: '2026-03-02',
        from: '2026-03-02T07:00:00.000Z',
        to: '2026-03-02T15:00:00.000Z',
      }),
    ]);
  });

  const twoUnits: World = {
    unit: 'ou-a',
    appointments: ['a1'],
    terms: [
      { assignmentId: 'a1', organizationUnitId: 'ou-a' },
      { assignmentId: 'b1', organizationUnitId: 'ou-b' },
    ],
  };

  it('neither shows nor counts what only another unit can see and repair', async () => {
    const result = await closingOf('2026-03', {
      ...twoUnits,
      bookings: [
        ['b1', '2026-03-02T05:00', '2026-03-02T19:00'],
        ['b1', '2026-03-03T08:00', null],
      ],
    });
    expect(result.metrics.ruleViolations).toBe(0);
    expect(result.findings.RULE_VIOLATIONS).toEqual([]);
  });

  it('shows a violation shared with another unit without that unit’s times', async () => {
    const result = await closingOf('2026-03', {
      ...twoUnits,
      bookings: [
        ['a1', '2026-03-02T05:00', '2026-03-02T11:00'],
        ['b1', '2026-03-02T11:45', '2026-03-02T17:45'],
      ],
    });
    expect(result.findings.RULE_VIOLATIONS).toEqual([
      {
        reason: 'MAX_DAILY_HOURS_EXCEEDED',
        message: 'This rule is broken together with working time in another organization unit.',
        personId: 'p1',
        day: '2026-03-02',
      },
    ]);
  });

  it('blocks only the month in which an open booking started', async () => {
    const world: World = { bookings: [['a1', '2026-01-10T08:00', null]] };
    const january = await closingOf('2026-01', world);
    expect(reasons(january.findings.RULE_VIOLATIONS)).toEqual(['OPEN_BOOKING']);
    const march = await closingOf('2026-03', world);
    expect(march.metrics).toMatchObject({ ruleViolations: 0, earlierOpenBookings: 1 });
    expect(march.findings.OPEN_BOOKINGS_BEFORE_PERIOD?.[0]?.day).toBe('2026-01-10');
  });

  it('compares only published shifts that start in the period', async () => {
    const shift = (startTime: string) => ({ startTime, persons: ['p1'] });
    const result = await closingOf('2026-02', {
      rosters: [
        { status: 'PUBLISHED', shifts: [shift('2026-02-24T07:00'), shift('2026-03-03T07:00')] },
        { status: 'DRAFT', shifts: [shift('2026-02-25T07:00')] },
      ],
    });
    expect(result.metrics.rosterMismatches).toBe(1);
  });

  it('counts an absence for the unit the appointment moved to while it ran', async () => {
    const moved = (unit: string) => ({
      unit,
      terms: [
        {
          assignmentId: 'a1',
          organizationUnitId: 'ou-a',
          effectiveTo: new Date('2026-03-01T00:00:00.000Z'),
        },
        {
          assignmentId: 'a1',
          organizationUnitId: 'ou-b',
          effectiveFrom: new Date('2026-03-01T00:00:00.000Z'),
        },
      ],
      expectedDays: { a1: ['2026-03-02', '2026-03-03'] },
      absences: [
        ['APPROVED', '2026-02-10', '2026-03-31'],
        ['REQUESTED', '2026-02-27', '2026-03-03'],
      ] as World['absences'],
    });
    const march = await closingOf('2026-03', moved('ou-b'));
    expect(march.metrics).toMatchObject({
      uncoveredDays: 0,
      missingBookings: 0,
      openLeaveRequests: 1,
    });
    // The old unit has no day of these absences in March.
    expect((await closingOf('2026-03', moved('ou-a'))).metrics.openLeaveRequests).toBe(0);
  });

  it('counts a balance warning only for the unit the account belongs to', async () => {
    const world: World = {
      terms: [{ assignmentId: 'a1', organizationUnitId: 'ou-b' }],
      accounts: [{ assignmentId: 'a1', periodStart: '2026-03-15T00:00:00.000Z' }],
    };
    expect((await closingOf('2026-03', { ...world, unit: 'ou-a' })).metrics.balanceAnomalies).toBe(
      0,
    );
    expect((await closingOf('2026-03', { ...world, unit: 'ou-b' })).metrics.balanceAnomalies).toBe(
      1,
    );
  });
});

describe('a unit without a team lead', () => {
  it('is named before the cut-off, as a warning', async () => {
    const period = {
      id: 'period-1',
      status: 'OPEN',
      organizationUnitId: 'ou-1',
      periodStart: new Date('2026-03-01T00:00:00.000Z'),
      periodEnd: new Date('2026-03-31T23:59:59.000Z'),
    };
    const findMany = async () => [];
    const db = {
      person: { findMany },
      employmentAssignment: { findMany },
      employmentTerm: { findMany },
      booking: { findMany },
      absence: { findMany },
      workflowInstance: { findMany, count: async () => 0 },
      roster: { findMany },
      timeAccount: { findMany, count: async () => 0 },
      closingPeriod: { findMany },
      $queryRaw: findMany,
    };
    const { metrics, findings } = await calculateClosingChecklistMetrics(
      db as never,
      period as never,
      async () => ({}) as never,
      {
        reviewForClosing: async () => ({
          missing: [],
          outsidePlan: [],
          expectsBookings: [],
          expectedDays: [],
        }),
      } as never,
    );
    expect(metrics.unitsWithoutLead).toBe(1);
    expect(findings.NO_UNIT_LEAD).toHaveLength(1);
  });
});
