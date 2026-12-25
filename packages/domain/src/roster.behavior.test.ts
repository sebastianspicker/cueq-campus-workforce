import { describe, expect, it } from 'vitest';
import { comparePlanVsActual, evaluatePlanVsActualCoverage } from './index.js';

describe('roster planning calculations through the public domain API', () => {
  it.each([
    {
      slots: [],
      expected: { totalSlots: 0, mismatchedSlots: 0, overstaffedSlots: 0, complianceRate: 1 },
    },
    {
      slots: [
        { slotId: 'morning', plannedHeadcount: 2, actualHeadcount: 2 },
        { slotId: 'late', plannedHeadcount: 1, actualHeadcount: 0 },
        { slotId: 'night', plannedHeadcount: 1, actualHeadcount: 2 },
      ],
      expected: { totalSlots: 3, mismatchedSlots: 1, overstaffedSlots: 1, complianceRate: 0.67 },
    },
  ])('compares planned and actual slot headcount', ({ slots, expected }) => {
    expect(comparePlanVsActual(slots)).toEqual(expected);
  });

  it('counts each covered worker once, merges adjacent bookings, and ignores non-work categories', () => {
    const result = evaluatePlanVsActualCoverage(
      [
        {
          shiftId: 'day',
          startTime: '2026-03-02T08:00:00.000Z',
          endTime: '2026-03-02T12:00:00.000Z',
          shiftType: 'DAY',
          minStaffing: 1,
          assignedPersonIds: ['ada', 'ada'],
        },
        {
          shiftId: 'late',
          startTime: '2026-03-02T12:00:00.000Z',
          endTime: '2026-03-02T16:00:00.000Z',
          shiftType: 'LATE',
          minStaffing: 2,
          assignedPersonIds: ['bea'],
        },
      ],
      [
        {
          personId: 'ada',
          startTime: '2026-03-02T08:00:00.000Z',
          endTime: '2026-03-02T10:00:00.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'ada',
          startTime: '2026-03-02T10:00:00.000Z',
          endTime: '2026-03-02T12:00:00.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'ada',
          startTime: '2026-03-02T08:30:00.000Z',
          endTime: '2026-03-02T11:30:00.000Z',
          timeTypeCategory: 'PAUSE',
        },
        {
          personId: 'bea',
          startTime: '2026-03-02T12:00:00.000Z',
          endTime: '2026-03-02T16:00:00.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'cy',
          startTime: '2026-03-02T14:00:00.000Z',
          endTime: '2026-03-02T16:00:00.000Z',
          timeTypeCategory: 'DEPLOYMENT',
        },
      ],
    );

    expect(result).toMatchObject({
      totalSlots: 2,
      mismatchedSlots: 0,
      complianceRate: 1,
      understaffedSlots: 0,
      coverageRate: 1,
      durationCoverageRate: 0.83,
    });
    expect(result.slots).toEqual([
      expect.objectContaining({
        shiftId: 'day',
        assignedHeadcount: 1,
        plannedHeadcount: 1,
        actualHeadcount: 1,
        actualCoveredMinutes: 240,
        durationCoverageRatio: 1,
        compliant: true,
      }),
      expect.objectContaining({
        shiftId: 'late',
        assignedHeadcount: 1,
        plannedHeadcount: 2,
        actualHeadcount: 2,
        actualCoveredMinutes: 360,
        durationCoverageRatio: 0.75,
        compliant: true,
      }),
    ]);
  });

  it('excludes short or non-overlapping bookings and reports understaffing', () => {
    const result = evaluatePlanVsActualCoverage(
      [
        {
          shiftId: 'short',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T10:00:00.000Z',
          shiftType: 'DAY',
          minStaffing: 2,
          assignedPersonIds: [],
        },
      ],
      [
        {
          personId: 'ada',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T08:45:00.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'bea',
          startTime: '2026-03-03T06:00:00.000Z',
          endTime: '2026-03-03T08:00:00.000Z',
          timeTypeCategory: 'WORK',
        },
      ],
      { coverageThreshold: 0.5 },
    );

    expect(result).toMatchObject({
      mismatchedSlots: 1,
      understaffedSlots: 1,
      coverageRate: 0,
      durationCoverageRate: 0,
    });
    expect(result.slots[0]).toMatchObject({ actualHeadcount: 0, delta: -2, compliant: false });
    expect(evaluatePlanVsActualCoverage([], [])).toMatchObject({ coverageRate: 1, slots: [] });
  });

  it('uses inclusive union thresholds and counts eligible unassigned workers', () => {
    const result = evaluatePlanVsActualCoverage(
      [
        {
          shiftId: 'threshold',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T09:01:00.000Z',
          shiftType: 'DAY',
          minStaffing: 2,
          assignedPersonIds: ['assigned', 'assigned'],
        },
      ],
      [
        {
          personId: 'assigned',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T08:15:00.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'assigned',
          startTime: '2026-03-03T08:15:00.000Z',
          endTime: '2026-03-03T08:30:30.000Z',
          timeTypeCategory: 'WORK',
        },
        {
          personId: 'unassigned',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T09:01:00.000Z',
          timeTypeCategory: 'DEPLOYMENT',
        },
        {
          personId: 'ignored',
          startTime: '2026-03-03T08:00:00.000Z',
          endTime: '2026-03-03T09:01:00.000Z',
          timeTypeCategory: 'PAUSE',
        },
      ],
      { coverageThreshold: 0.5 },
    );

    expect(result).toMatchObject({
      mismatchedSlots: 0,
      durationCoverageRate: 0.75,
    });
    expect(result.slots[0]).toMatchObject({
      assignedHeadcount: 1,
      plannedHeadcount: 2,
      actualHeadcount: 2,
      actualCoveredMinutes: 91.5,
      durationCoverageRatio: 0.75,
      compliant: true,
    });
  });
});

describe('plan versus actual judges gaps, not extra people', () => {
  const at = (hour: number) => `2026-03-02T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const slot = (shiftId: string, from: number, to: number, people: string[] = []) => ({
    shiftId,
    startTime: at(from),
    endTime: at(to),
    shiftType: 'DAY',
    minStaffing: 1,
    assignedPersonIds: people,
  });
  const booking = (personId: string, from: number, to: number) => ({
    personId,
    startTime: at(from),
    endTime: at(to),
    timeTypeCategory: 'WORK',
  });

  it('reports a second person as overstaffing, not as a mismatch', () => {
    expect(
      evaluatePlanVsActualCoverage(
        [slot('a', 8, 12)],
        [booking('ada', 8, 12), booking('bea', 8, 12)],
      ),
    ).toMatchObject({
      mismatchedSlots: 0,
      overstaffedSlots: 1,
      complianceRate: 1,
      durationCoverageRate: 1,
    });
  });

  it('does not let extra people on one shift cover an empty one', () => {
    expect(
      evaluatePlanVsActualCoverage(
        [slot('a', 8, 12), slot('b', 13, 17)],
        [booking('ada', 8, 12), booking('bea', 8, 12)],
      ),
    ).toMatchObject({ mismatchedSlots: 1, durationCoverageRate: 0.5 });
  });

  it('counts one booking for one of two shifts at the same time, the assigned one', () => {
    const result = evaluatePlanVsActualCoverage(
      [slot('a', 8, 12), slot('b', 8, 12, ['ada'])],
      [booking('ada', 8, 12)],
    );
    expect(result).toMatchObject({ understaffedSlots: 1, mismatchedSlots: 1 });
    expect(result.slots.map((entry) => entry.actualHeadcount)).toEqual([0, 1]);
  });

  it('never rounds to complete while one slot is open', () => {
    const slots = Array.from({ length: 300 }, (_, index) => ({
      slotId: `${index}`,
      plannedHeadcount: 1,
      actualHeadcount: index === 0 ? 0 : 1,
    }));
    expect(comparePlanVsActual(slots).complianceRate).toBe(0.99);
  });
});
