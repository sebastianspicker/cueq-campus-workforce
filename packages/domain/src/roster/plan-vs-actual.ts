import { isWorkingTimeCategory } from '../constants.js';
import { roundToTwo } from '../numerical/precision.js';

export interface PlanVsActualSlot {
  slotId: string;
  plannedHeadcount: number;
  actualHeadcount: number;
}

export interface PlanVsActualResult {
  totalSlots: number;
  mismatchedSlots: number;
  /** For information only: more people than planned is not a gap in the plan. */
  overstaffedSlots: number;
  complianceRate: number;
}

/** A rate only reads 1 when nothing is missing; rounding must not hide one open slot among hundreds. */
function rate(part: number, whole: number): number {
  if (part >= whole) return 1;
  return Math.min(roundToTwo(part / whole), 0.99);
}

/** Summarize understaffed slots without treating an empty plan as a failure. */
export function comparePlanVsActual(slots: PlanVsActualSlot[]): PlanVsActualResult {
  if (slots.length === 0) {
    return {
      totalSlots: 0,
      mismatchedSlots: 0,
      overstaffedSlots: 0,
      complianceRate: 1,
    };
  }

  const mismatchedSlots = slots.filter(
    (slot) => slot.actualHeadcount < slot.plannedHeadcount,
  ).length;

  return {
    totalSlots: slots.length,
    mismatchedSlots,
    overstaffedSlots: slots.filter((slot) => slot.actualHeadcount > slot.plannedHeadcount).length,
    complianceRate: rate(slots.length - mismatchedSlots, slots.length),
  };
}

export interface PlanVsActualCoverageSlot {
  shiftId: string;
  startTime: string;
  endTime: string;
  shiftType: string;
  minStaffing: number;
  assignedPersonIds: string[];
}

export interface PlanVsActualBooking {
  personId: string;
  startTime: string;
  endTime: string;
  timeTypeCategory: string;
}

export interface PlanVsActualCoverageSlotResult {
  shiftId: string;
  startTime: string;
  endTime: string;
  shiftType: string;
  minStaffing: number;
  assignedHeadcount: number;
  plannedHeadcount: number;
  actualHeadcount: number;
  delta: number;
  compliant: boolean;
  plannedDurationMinutes: number;
  actualCoveredMinutes: number;
  durationCoverageRatio: number;
}

export interface PlanVsActualCoverageResult extends PlanVsActualResult {
  understaffedSlots: number;
  coverageRate: number;
  durationCoverageRate: number;
  slots: PlanVsActualCoverageSlotResult[];
}

type MinuteRange = { start: number; end: number };

type ParsedCoverageSlot = PlanVsActualCoverageSlot & {
  startMs: number;
  endMs: number;
};

type ParsedBooking = {
  personId: string;
  startMs: number;
  endMs: number;
  inputIndex: number;
};

type BookingIntervalIndex = {
  eligibleBookings: ParsedBooking[];
  indexedBookings: ParsedBooking[];
  prefixMaximumEnd: number[];
  nonIndexableBookings: ParsedBooking[];
};

function overlapRange(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): MinuteRange | null {
  if (aStart >= bEnd || bStart >= aEnd) {
    return null;
  }

  return {
    start: Math.max(aStart, bStart),
    end: Math.min(aEnd, bEnd),
  };
}

function parseCoverageSlot(slot: PlanVsActualCoverageSlot): ParsedCoverageSlot {
  return {
    ...slot,
    startMs: new Date(slot.startTime).getTime(),
    endMs: new Date(slot.endTime).getTime(),
  };
}

function buildBookingIntervalIndex(bookings: PlanVsActualBooking[]): BookingIntervalIndex {
  const eligibleBookings: ParsedBooking[] = [];
  const indexedBookings: ParsedBooking[] = [];
  const nonIndexableBookings: ParsedBooking[] = [];

  bookings.forEach((booking, inputIndex) => {
    if (!isWorkingTimeCategory(booking.timeTypeCategory)) {
      return;
    }

    const parsedBooking = {
      personId: booking.personId,
      startMs: new Date(booking.startTime).getTime(),
      endMs: new Date(booking.endTime).getTime(),
      inputIndex,
    };
    eligibleBookings.push(parsedBooking);

    if (
      Number.isFinite(parsedBooking.startMs) &&
      Number.isFinite(parsedBooking.endMs) &&
      parsedBooking.startMs < parsedBooking.endMs
    ) {
      indexedBookings.push(parsedBooking);
    } else {
      nonIndexableBookings.push(parsedBooking);
    }
  });

  indexedBookings.sort(
    (left, right) => left.startMs - right.startMs || left.inputIndex - right.inputIndex,
  );

  const prefixMaximumEnd: number[] = [];
  let maximumEnd = Number.NEGATIVE_INFINITY;
  for (const booking of indexedBookings) {
    maximumEnd = Math.max(maximumEnd, booking.endMs);
    prefixMaximumEnd.push(maximumEnd);
  }

  return { eligibleBookings, indexedBookings, prefixMaximumEnd, nonIndexableBookings };
}

function firstBookingStartingAtOrAfter(bookings: ParsedBooking[], instant: number): number {
  let low = 0;
  let high = bookings.length;

  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const booking = bookings[middle];
    if (booking && booking.startMs < instant) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low;
}

function overlapsSlot(slot: ParsedCoverageSlot, booking: ParsedBooking): boolean {
  return !(slot.startMs >= booking.endMs || booking.startMs >= slot.endMs);
}

function queryBookingIntervalIndex(
  slot: ParsedCoverageSlot,
  index: BookingIntervalIndex,
): ParsedBooking[] {
  if (
    !Number.isFinite(slot.startMs) ||
    !Number.isFinite(slot.endMs) ||
    slot.startMs >= slot.endMs
  ) {
    return index.eligibleBookings.filter((booking) => overlapsSlot(slot, booking));
  }

  const matches: ParsedBooking[] = [];
  let bookingIndex = firstBookingStartingAtOrAfter(index.indexedBookings, slot.endMs) - 1;

  while (bookingIndex >= 0) {
    const maximumEnd = index.prefixMaximumEnd[bookingIndex];
    if (maximumEnd === undefined || maximumEnd <= slot.startMs) {
      break;
    }

    const booking = index.indexedBookings[bookingIndex];
    if (booking && booking.endMs > slot.startMs) {
      matches.push(booking);
    }
    bookingIndex -= 1;
  }

  for (const booking of index.nonIndexableBookings) {
    if (overlapsSlot(slot, booking)) {
      matches.push(booking);
    }
  }

  matches.sort((left, right) => left.inputIndex - right.inputIndex);
  return matches;
}

function mergeMinuteRanges(ranges: MinuteRange[]): number {
  if (ranges.length === 0) {
    return 0;
  }

  const sortedRanges = [...ranges].sort((left, right) => left.start - right.start);
  let total = 0;
  let current = sortedRanges[0];

  for (let index = 1; index < sortedRanges.length; index += 1) {
    const next = sortedRanges[index];
    if (!current || !next) {
      continue;
    }

    if (next.start <= current.end) {
      current.end = Math.max(current.end, next.end);
      continue;
    }

    total += current.end - current.start;
    current = { ...next };
  }

  if (!current) {
    return total;
  }

  total += current.end - current.start;
  return total / 60_000;
}

function slotDurationMinutes(slot: ParsedCoverageSlot): number {
  return (slot.endMs - slot.startMs) / 60_000;
}

// Minimum staffing is the legal/operational floor; explicit assignments can
// raise the planned headcount for a concrete shift.
function plannedHeadcount(slot: PlanVsActualCoverageSlot): number {
  return Math.max(slot.minStaffing, new Set(slot.assignedPersonIds).size);
}

function collectBookingRangesByPerson(
  slot: ParsedCoverageSlot,
  bookingIndex: BookingIntervalIndex,
): Map<string, MinuteRange[]> {
  const bookingRangesByPerson = new Map<string, MinuteRange[]>();

  for (const booking of queryBookingIntervalIndex(slot, bookingIndex)) {
    const coveredRange = overlapRange(slot.startMs, slot.endMs, booking.startMs, booking.endMs);
    if (!coveredRange) {
      continue;
    }

    const ranges = bookingRangesByPerson.get(booking.personId) ?? [];
    ranges.push({
      start: coveredRange.start - slot.startMs,
      end: coveredRange.end - slot.startMs,
    });
    bookingRangesByPerson.set(booking.personId, ranges);
  }

  return bookingRangesByPerson;
}

type SlotState = {
  slot: ParsedCoverageSlot;
  assigned: Set<string>;
  plannedHeadcount: number;
  /** Booked time within the slot per person, relative to its start. */
  ranges: Map<string, MinuteRange[]>;
  coveredMinutes: Map<string, number>;
};

/** The parts of the ranges that no other slot has counted for this person yet. */
function unclaimed(ranges: MinuteRange[], claimed: MinuteRange[]): MinuteRange[] {
  return claimed.reduce(
    (open, taken) =>
      open.flatMap((range) =>
        [
          { start: range.start, end: Math.min(range.end, taken.start) },
          { start: Math.max(range.start, taken.end), end: range.end },
        ].filter((part) => part.start < part.end),
      ),
    ranges,
  );
}

/**
 * Counts every booked minute of a person for one slot only, so that one booking cannot staff two
 * shifts at the same time. It goes to the shift the person is assigned to, then to a shift that is
 * still short, then to any other.
 */
function assignCoverage(states: SlotState[], coverageThreshold: number): void {
  const claimed = new Map<string, MinuteRange[]>();
  const ordered = [...states].sort((left, right) => left.slot.startMs - right.slot.startMs);
  const passes: Array<(state: SlotState, personId: string) => boolean> = [
    (state, personId) => state.assigned.has(personId),
    (state) => state.coveredMinutes.size < state.plannedHeadcount,
    () => true,
  ];
  for (const isEligible of passes) {
    for (const state of ordered) {
      const { slot } = state;
      for (const [personId, ranges] of state.ranges) {
        if (state.coveredMinutes.has(personId) || !isEligible(state, personId)) continue;
        const taken = claimed.get(personId) ?? [];
        const open = unclaimed(
          ranges.map(({ start, end }) => ({
            start: start + slot.startMs,
            end: end + slot.startMs,
          })),
          taken,
        );
        const minutes = mergeMinuteRanges(open.map((range) => ({ ...range })));
        if (minutes === 0 || minutes < slotDurationMinutes(slot) * coverageThreshold) continue;
        state.coveredMinutes.set(personId, minutes);
        claimed.set(personId, [...taken, ...open]);
      }
    }
  }
}

function slotResult(state: SlotState): PlanVsActualCoverageSlotResult {
  const { slot } = state;
  const durationMinutes = slotDurationMinutes(slot);
  const actualHeadcount = state.coveredMinutes.size;
  // Extra people do not make up for the time a planned place was empty.
  const coveredMinutes = Math.min(
    [...state.coveredMinutes.values()].reduce((sum, minutes) => sum + minutes, 0),
    Math.max(durationMinutes, 0) * state.plannedHeadcount,
  );

  return {
    shiftId: slot.shiftId,
    startTime: slot.startTime,
    endTime: slot.endTime,
    shiftType: slot.shiftType,
    minStaffing: slot.minStaffing,
    assignedHeadcount: state.assigned.size,
    plannedHeadcount: state.plannedHeadcount,
    actualHeadcount,
    delta: actualHeadcount - state.plannedHeadcount,
    compliant: actualHeadcount >= state.plannedHeadcount,
    plannedDurationMinutes: durationMinutes,
    actualCoveredMinutes: roundToTwo(coveredMinutes),
    durationCoverageRatio:
      durationMinutes > 0 && actualHeadcount > 0
        ? rate(coveredMinutes, durationMinutes * state.plannedHeadcount)
        : 0,
  };
}

function countUnderstaffedSlots(slotResults: PlanVsActualCoverageSlotResult[]): number {
  return slotResults.filter((slot) => slot.actualHeadcount < slot.minStaffing).length;
}

function totalPlannedCoverageMinutes(slotResults: PlanVsActualCoverageSlotResult[]): number {
  return slotResults.reduce(
    (sum, slot) => sum + slot.plannedDurationMinutes * slot.plannedHeadcount,
    0,
  );
}

function totalActualCoverageMinutes(slotResults: PlanVsActualCoverageSlotResult[]): number {
  return slotResults.reduce((sum, slot) => sum + slot.actualCoveredMinutes, 0);
}

/** Compare planned staffing with actual work coverage using a configurable duration threshold. */
export function evaluatePlanVsActualCoverage(
  slots: PlanVsActualCoverageSlot[],
  bookings: PlanVsActualBooking[],
  options: { coverageThreshold?: number } = {},
): PlanVsActualCoverageResult {
  // A tiny overlap should not count as staffing coverage for the whole shift.
  // Defaulting to 50% keeps the pilot metric useful until a richer attendance
  // policy is configured per roster type.
  const coverageThreshold = options.coverageThreshold ?? 0.5;

  if (slots.length === 0) {
    return {
      totalSlots: 0,
      mismatchedSlots: 0,
      overstaffedSlots: 0,
      complianceRate: 1,
      understaffedSlots: 0,
      coverageRate: 1,
      durationCoverageRate: 1,
      slots: [],
    };
  }

  const bookingIndex = buildBookingIntervalIndex(bookings);

  const states: SlotState[] = slots.map((entry) => {
    const slot = parseCoverageSlot(entry);
    return {
      slot,
      assigned: new Set(slot.assignedPersonIds),
      plannedHeadcount: plannedHeadcount(slot),
      ranges: collectBookingRangesByPerson(slot, bookingIndex),
      coveredMinutes: new Map(),
    };
  });
  assignCoverage(states, coverageThreshold);
  const slotResults = states.map(slotResult);

  const summary = comparePlanVsActual(
    slotResults.map((slot) => ({
      slotId: slot.shiftId,
      plannedHeadcount: slot.plannedHeadcount,
      actualHeadcount: slot.actualHeadcount,
    })),
  );

  const understaffedSlots = countUnderstaffedSlots(slotResults);
  const totalPlannedMinutes = totalPlannedCoverageMinutes(slotResults);
  const totalActualMinutes = totalActualCoverageMinutes(slotResults);

  return {
    ...summary,
    understaffedSlots,
    coverageRate: rate(slotResults.length - understaffedSlots, slotResults.length),
    durationCoverageRate:
      totalPlannedMinutes > 0 ? rate(totalActualMinutes, totalPlannedMinutes) : 1,
    slots: slotResults,
  };
}
