import { TimeTypeCategory } from '@cueq/database';
import { DEFAULT_BREAK_RULE, POLICY_HISTORY, type PolicyCatalogRule } from '@cueq/policy';
import { describe, expect, it } from 'vitest';
import {
  MAX_CHECKLIST_FINDINGS,
  calculateClosingBookingMetrics,
  type ClosingChecklistBooking,
} from './closing-checklist-rules.js';

const thresholds = { dailyMaxMinutes: 16 * 60, minRestMinutes: 11 * 60 };
const periodStart = new Date('2026-03-01T00:00:00.000Z');
const periodEnd = new Date('2026-03-31T23:59:59.999Z');

function booking(
  assignmentId: string,
  startTime: string,
  endTime: string,
  category: TimeTypeCategory = TimeTypeCategory.WORK,
): ClosingChecklistBooking {
  return {
    id: `booking-${assignmentId}-${startTime}`,
    personId: 'person-1',
    assignmentId,
    startTime: new Date(startTime),
    endTime: new Date(endTime),
    timeType: { category },
  };
}

type Input = Parameters<typeof calculateClosingBookingMetrics>[0];

/** A global period in which every appointment is expected to have bookings. */
function metricsOf(input: Partial<Input> & Pick<Input, 'bookings'>) {
  const appointments = input.appointments ?? [
    { personId: 'person-1', assignmentId: 'assignment-a' },
  ];
  return calculateClosingBookingMetrics({
    periodId: 'period-1',
    periodStart,
    periodEnd,
    thresholds,
    appointments,
    absences: [],
    plan: {
      expectsBookings: new Set(appointments.map((appointment) => appointment.assignmentId)),
      expectedDays: new Map(),
    },
    today: '2026-04-05',
    inUnit: () => true,
    recordsTime: () => true,
    ...input,
  });
}

const both = [
  { personId: 'person-1', assignmentId: 'assignment-a' },
  { personId: 'person-1', assignmentId: 'assignment-b' },
];

/** Metrics of one appointment with these bookings and the regular limits, times in UTC. */
function evaluate(
  bookings: ClosingChecklistBooking[],
  limits: Partial<typeof thresholds> = {},
  history?: PolicyCatalogRule[],
) {
  return metricsOf({
    bookings,
    thresholds: { dailyMaxMinutes: 600, minRestMinutes: 660, ...limits },
    policyHistory: history,
  });
}
const work = (start: string, end: string, category?: TimeTypeCategory) =>
  booking('assignment-a', `${start}:00.000Z`, `${end}:00.000Z`, category);

describe('closing checklist working-time rules', () => {
  it('accepts a night shift from 22:00 to 06:30 with a break after midnight', async () => {
    const night = [
      work('2026-03-02T21:00', '2026-03-02T23:30'),
      work('2026-03-02T23:30', '2026-03-03T00:00', TimeTypeCategory.PAUSE),
      work('2026-03-03T00:00', '2026-03-03T05:30'),
    ];
    expect(await evaluate(night)).toMatchObject({ ruleViolations: 0, bookingGaps: 0 });
  });

  it('accepts a lunch break taken by clocking out', async () => {
    const day = [
      work('2026-03-02T07:00', '2026-03-02T11:00'),
      work('2026-03-02T11:30', '2026-03-02T15:30'),
    ];
    expect((await evaluate(day)).ruleViolations).toBe(0);
  });

  it('counts home office as working time', async () => {
    const result = await evaluate([
      work('2026-03-02T06:00', '2026-03-02T12:00', TimeTypeCategory.HOME_OFFICE),
      work('2026-03-02T13:00', '2026-03-02T21:00', TimeTypeCategory.HOME_OFFICE),
    ]);
    expect(result.missingBookings).toBe(0);
    expect(
      result.findings.RULE_VIOLATIONS.filter(({ reason }) => reason === 'MAX_DAILY_HOURS_EXCEEDED'),
    ).toHaveLength(1);
  });

  it('shows a 50 h week as a warning and ignores single days above 8 h', async () => {
    const week = [2, 3, 4, 5, 6].flatMap((day) => [
      work(`2026-03-0${day}T06:00`, `2026-03-0${day}T11:00`),
      work(`2026-03-0${day}T11:45`, `2026-03-0${day}T16:45`),
    ]);
    const result = await evaluate(week);
    expect(result).toMatchObject({ ruleViolations: 0, workingTimeWarnings: 1 });
    expect(result.findings.WORKING_TIME_WARNINGS).toEqual([
      expect.objectContaining({
        reason: 'MAX_WEEKLY_HOURS_EXTENDED_RANGE',
        personId: 'person-1',
      }),
    ]);
  });

  it('uses the rule version in force at the start of the period', async () => {
    const stricter = {
      ...DEFAULT_BREAK_RULE,
      id: 'break-v2',
      version: 2,
      effectiveFrom: '2026-04-01',
      thresholds: [{ workedHoursMin: 6, requiredBreakMinutes: 60 }],
    };
    const history = [...POLICY_HISTORY, stricter];
    const day = [
      work('2026-03-02T07:00', '2026-03-02T11:00'),
      work('2026-03-02T11:30', '2026-03-02T15:30'),
    ];
    expect((await evaluate(day, {}, history)).ruleViolations).toBe(0);
    expect(
      (await evaluate(day, {}, [...POLICY_HISTORY, { ...stricter, effectiveFrom: '2026-03-01' }]))
        .ruleViolations,
    ).toBe(1);
  });
});

describe('closing checklist appointment metrics', () => {
  it('does not use leave from one appointment as coverage for another', async () => {
    const result = await metricsOf({
      bookings: [],
      appointments: both,
      absences: [
        {
          assignmentId: 'assignment-b',
          type: 'ANNUAL_LEAVE',
          startDate: periodStart,
          endDate: periodStart,
        },
      ],
    });

    expect(result.missingBookings).toBe(1);
  });

  it('names work on a day of approved leave, but not on a sick day or in the other appointment', async () => {
    const day = new Date('2026-03-02T00:00:00.000Z');
    const work = booking('assignment-a', '2026-03-02T08:00:00.000Z', '2026-03-02T12:00:00.000Z');
    const during = (type: 'ANNUAL_LEAVE' | 'SICK', assignmentId = 'assignment-a') =>
      metricsOf({
        bookings: [work],
        appointments: both,
        absences: [{ assignmentId, type, startDate: day, endDate: day }],
      });

    const result = await during('ANNUAL_LEAVE');
    expect(result.leaveDaysWorked).toBe(1);
    expect(result.findings.WORK_DURING_LEAVE).toMatchObject([
      { bookingId: work.id, day: '2026-03-02' },
    ]);
    expect((await during('SICK')).leaveDaysWorked).toBe(0);
    expect((await during('ANNUAL_LEAVE', 'assignment-b')).leaveDaysWorked).toBe(0);
  });

  it('evaluates rest and booking gaps across all appointments of one person', async () => {
    const first = booking('assignment-a', '2026-03-02T08:00:00.000Z', '2026-03-02T12:00:00.000Z');
    const second = booking('assignment-b', '2026-03-02T17:00:00.000Z', '2026-03-02T20:00:00.000Z');

    const result = await metricsOf({ bookings: [first, second], appointments: both });

    expect(result.missingBookings).toBe(0);
    expect(result.bookingGaps).toBe(1);
    // The pause between the two appointments is the break; one split day needs no rest.
    expect(result.ruleViolations).toBe(0);
  });

  it('does not count the overnight gap between two working days', async () => {
    const monday = booking('assignment-a', '2026-03-02T07:00:00.000Z', '2026-03-02T15:00:00.000Z');
    const tuesday = booking('assignment-a', '2026-03-03T07:00:00.000Z', '2026-03-03T15:00:00.000Z');

    const result = await metricsOf({ bookings: [monday, tuesday] });

    expect(result.bookingGaps).toBe(0);
  });

  it('clips legacy oversized bookings to the closing period and flags the source record', async () => {
    const oversized = booking(
      'assignment-a',
      '2020-01-01T00:00:00.000Z',
      '2030-01-01T00:00:00.000Z',
    );

    const result = await metricsOf({ bookings: [oversized] });

    expect(result.ruleViolations).toBeGreaterThan(0);
  });

  it('preserves the complete Berlin workday at a UTC month boundary', async () => {
    const bookings = [
      booking('assignment-a', '2026-02-28T23:00:00.000Z', '2026-03-01T07:00:00.000Z'),
      booking(
        'assignment-a',
        '2026-03-01T07:00:00.000Z',
        '2026-03-01T07:45:00.000Z',
        TimeTypeCategory.PAUSE,
      ),
      booking('assignment-a', '2026-03-01T07:45:00.000Z', '2026-03-01T16:15:00.000Z'),
    ];

    const result = await metricsOf({ bookings });

    expect(result.ruleViolations).toBeGreaterThan(0);
  });

  it('names open and oversized bookings', async () => {
    const open = {
      ...booking('assignment-a', '2026-03-03T08:00:00.000Z', '2026-03-03T09:00:00.000Z'),
      endTime: null,
    };
    const oversized = booking(
      'assignment-a',
      '2020-01-01T00:00:00.000Z',
      '2030-01-01T00:00:00.000Z',
    );
    const all = [
      open,
      oversized,
      ...Array.from({ length: MAX_CHECKLIST_FINDINGS }, (_, index) => ({
        ...open,
        id: `open-${index}`,
      })),
    ];

    const result = await metricsOf({ bookings: all });

    expect(result.ruleViolations).toBeGreaterThan(MAX_CHECKLIST_FINDINGS);
    expect(result.findings.RULE_VIOLATIONS).toHaveLength(result.ruleViolations);
    expect(result.findings.RULE_VIOLATIONS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: 'OPEN_BOOKING',
          bookingId: open.id,
          personId: 'person-1',
          assignmentId: 'assignment-a',
        }),
        expect.objectContaining({ reason: 'OVERSIZED_BOOKING', bookingId: oversized.id }),
      ]),
    );
  });

  it('reports each policy violation with its code and message', async () => {
    const long = booking('assignment-b', '2026-03-05T04:00:00.000Z', '2026-03-05T22:00:00.000Z');

    const result = await metricsOf({ bookings: [long] });

    expect(result.ruleViolations).toBeGreaterThan(0);
    expect(result.findings.RULE_VIOLATIONS).toHaveLength(result.ruleViolations);
    for (const finding of result.findings.RULE_VIOLATIONS) {
      expect(finding).toMatchObject({ personId: 'person-1' });
      expect(finding.reason).toMatch(/^[A-Z_]+$/);
      expect(finding.message.length).toBeGreaterThan(0);
    }
  });

  it('lists every appointment without coverage', async () => {
    const appointments = Array.from({ length: MAX_CHECKLIST_FINDINGS + 5 }, (_, index) => ({
      personId: `person-${index}`,
      assignmentId: `assignment-${index}`,
    }));

    const result = await metricsOf({
      bookings: [],
      appointments,
      absences: [
        {
          assignmentId: 'assignment-0',
          type: 'ANNUAL_LEAVE',
          startDate: periodStart,
          endDate: periodStart,
        },
      ],
    });

    expect(result.missingBookings).toBe(appointments.length - 1);
    expect(result.findings.MISSING_BOOKINGS).toHaveLength(appointments.length - 1);
    expect(result.findings.MISSING_BOOKINGS[0]).toMatchObject({
      reason: 'NO_BOOKING_OR_ABSENCE',
      personId: 'person-1',
      assignmentId: 'assignment-1',
    });
  });
});
