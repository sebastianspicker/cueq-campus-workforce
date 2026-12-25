import { DEFAULT_LEAVE_TERM_CHANGE_POLICY, type LeaveRule } from '@cueq/policy';
import { prorateEntitlementDays } from '../absence/leave-entitlement.js';
import { calculateLeaveLedger } from '../absence/leave-ledger-calculation.js';
import type { LeaveLedgerInput, LeaveLedgerResult } from '../absence/leave-ledger.types.js';
import { parseDateOnly, parseDateOrDateTime } from '../calendar/date-parsing.js';

const DAY_MILLISECONDS = 86_400_000;

export interface AssignmentLeaveSegment {
  from: string;
  to: string;
  weeklyHours: number;
  workingDays: number[];
  rule: LeaveRule;
}

export interface AssignmentLeaveCalculationPolicy {
  proration: 'CALENDAR_DAYS';
  partTimeBasis: 'WEEKLY_HOURS' | 'WORKING_DAYS';
  rounding: 'TWO_DECIMALS_AT_TOTAL';
  carryOverPolicyAt: 'YEAR_START' | 'YEAR_END' | 'AS_OF';
}

export interface AssignmentLeaveLedgerInput extends LeaveLedgerInput {
  segments: AssignmentLeaveSegment[];
  calculationPolicy?: AssignmentLeaveCalculationPolicy;
}

export type AssignmentLeaveLedgerErrorCode =
  | 'INVALID_CALCULATION_POLICY'
  | 'INVALID_SEGMENT_COVERAGE';

/** Typed configuration failure for callers that map domain errors to API responses. */
export class AssignmentLeaveLedgerError extends Error {
  readonly code: AssignmentLeaveLedgerErrorCode;

  constructor(code: AssignmentLeaveLedgerErrorCode, message: string) {
    super(message);
    this.name = 'AssignmentLeaveLedgerError';
    this.code = code;
  }
}

interface NormalizedSegment {
  segment: AssignmentLeaveSegment;
  from: number;
  to: number;
}

interface CoveredInterval {
  from: number;
  to: number;
}

function utcDateTimestamp(value: string): number {
  const date = parseDateOrDateTime(value);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function normalizedWorkingDays(days: number[]): number[] {
  for (const day of days) {
    if (!Number.isInteger(day) || day < 1 || day > 7) {
      throw new AssignmentLeaveLedgerError(
        'INVALID_SEGMENT_COVERAGE',
        'Segment working days must be ISO weekdays from 1 through 7.',
      );
    }
  }
  return [...new Set(days)].sort((left, right) => left - right);
}

function normalizeSegments(segments: AssignmentLeaveSegment[]): NormalizedSegment[] {
  return segments
    .map((segment) => {
      const from = parseDateOnly(segment.from).getTime();
      const to = parseDateOnly(segment.to).getTime();
      if (from > to || !Number.isFinite(segment.weeklyHours)) {
        throw new AssignmentLeaveLedgerError(
          'INVALID_SEGMENT_COVERAGE',
          'Leave segments require ordered dates and finite weekly hours.',
        );
      }
      normalizedWorkingDays(segment.workingDays);
      return { segment, from, to };
    })
    .sort((left, right) => left.from - right.from || left.to - right.to);
}

function coveredEmploymentInterval(input: LeaveLedgerInput): CoveredInterval | undefined {
  const yearFrom = Date.UTC(input.year, 0, 1);
  const yearTo = Date.UTC(input.year, 11, 31);
  const employmentFrom = input.employmentStartDate
    ? utcDateTimestamp(input.employmentStartDate)
    : yearFrom;
  const employmentTo = input.employmentEndDate ? utcDateTimestamp(input.employmentEndDate) : yearTo;
  const from = Math.max(yearFrom, employmentFrom);
  const to = Math.min(yearTo, employmentTo);
  return from <= to ? { from, to } : undefined;
}

function clipAndValidateCoverage(
  segments: NormalizedSegment[],
  covered: CoveredInterval,
): NormalizedSegment[] {
  const clipped = segments
    .map(({ segment, from, to }) => ({
      segment,
      from: Math.max(from, covered.from),
      to: Math.min(to, covered.to),
    }))
    .filter(({ from, to }) => from <= to);

  if (clipped[0]?.from !== covered.from || clipped.at(-1)?.to !== covered.to) {
    throw new AssignmentLeaveLedgerError(
      'INVALID_SEGMENT_COVERAGE',
      'Leave segments must cover the complete employment interval in the ledger year.',
    );
  }

  for (let index = 1; index < clipped.length; index += 1) {
    const previous = clipped[index - 1];
    const current = clipped[index];
    if (previous === undefined || current === undefined) continue;
    if (current.from <= previous.to) {
      throw new AssignmentLeaveLedgerError(
        'INVALID_SEGMENT_COVERAGE',
        'Leave segments must not overlap within the employment interval.',
      );
    }
    if (current.from !== previous.to + DAY_MILLISECONDS) {
      throw new AssignmentLeaveLedgerError(
        'INVALID_SEGMENT_COVERAGE',
        'Leave segments must not leave gaps within the employment interval.',
      );
    }
  }

  return clipped;
}

function sameNumberSet(left: number[], right: number[]): boolean {
  const normalizedLeft = normalizedWorkingDays(left);
  const normalizedRight = normalizedWorkingDays(right);
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((value, index) => value === normalizedRight[index])
  );
}

function sameLeaveRule(left: LeaveRule, right: LeaveRule): boolean {
  return (
    left.annualEntitlementDays === right.annualEntitlementDays &&
    left.fullTimeWeeklyHours === right.fullTimeWeeklyHours &&
    left.workDaysPerWeek === right.workDaysPerWeek &&
    left.proRataOnEntry === right.proRataOnEntry &&
    left.proRataOnExit === right.proRataOnExit &&
    left.carryOver.enabled === right.carryOver.enabled &&
    left.carryOver.maxDays === right.carryOver.maxDays &&
    left.carryOver.forfeitureDeadline === right.carryOver.forfeitureDeadline
  );
}

function sameBusinessConfiguration(
  left: AssignmentLeaveSegment,
  right: AssignmentLeaveSegment,
): boolean {
  return (
    left.weeklyHours === right.weeklyHours &&
    sameNumberSet(left.workingDays, right.workingDays) &&
    sameLeaveRule(left.rule, right.rule)
  );
}

function supportedPolicy(
  policy: AssignmentLeaveCalculationPolicy = DEFAULT_LEAVE_TERM_CHANGE_POLICY,
): AssignmentLeaveCalculationPolicy {
  if (
    policy.proration !== 'CALENDAR_DAYS' ||
    !['WEEKLY_HOURS', 'WORKING_DAYS'].includes(policy.partTimeBasis) ||
    policy.rounding !== 'TWO_DECIMALS_AT_TOTAL' ||
    !['YEAR_START', 'YEAR_END', 'AS_OF'].includes(policy.carryOverPolicyAt)
  ) {
    throw new AssignmentLeaveLedgerError(
      'INVALID_CALCULATION_POLICY',
      'The assignment leave calculation policy is incomplete or unsupported.',
    );
  }
  return policy;
}

function coveredDays(segment: NormalizedSegment): number {
  return (segment.to - segment.from) / DAY_MILLISECONDS + 1;
}

function partTimeRatio(
  segment: AssignmentLeaveSegment,
  basis: AssignmentLeaveCalculationPolicy['partTimeBasis'],
): number {
  if (basis === 'WEEKLY_HOURS') {
    return Math.max(segment.weeklyHours / segment.rule.fullTimeWeeklyHours, 0);
  }
  return Math.max(
    normalizedWorkingDays(segment.workingDays).length / segment.rule.workDaysPerWeek,
    0,
  );
}

function policyTimestamp(
  input: AssignmentLeaveLedgerInput,
  policy: AssignmentLeaveCalculationPolicy,
  covered: CoveredInterval,
): number {
  const requested =
    policy.carryOverPolicyAt === 'YEAR_START'
      ? Date.UTC(input.year, 0, 1)
      : policy.carryOverPolicyAt === 'YEAR_END'
        ? Date.UTC(input.year, 11, 31)
        : utcDateTimestamp(input.asOfDate);
  return Math.min(Math.max(requested, covered.from), covered.to);
}

function segmentAt(segments: NormalizedSegment[], timestamp: number): AssignmentLeaveSegment {
  const selected = segments.find((segment) => segment.from <= timestamp && timestamp <= segment.to);
  if (selected === undefined) {
    throw new AssignmentLeaveLedgerError(
      'INVALID_SEGMENT_COVERAGE',
      'No leave segment supplies the selected carry-over policy instant.',
    );
  }
  return selected.segment;
}

/**
 * Compute a ledger across versioned assignment terms. Entitlement follows working days per week
 * (TV-L §26(1)) unless a `termChanges` policy asks for weekly hours; differing terms are weighted
 * by their calendar days, with the university default when no policy says otherwise.
 */
export function calculateAssignmentLeaveLedger(
  input: AssignmentLeaveLedgerInput,
): LeaveLedgerResult {
  const normalized = normalizeSegments(input.segments);
  const covered = coveredEmploymentInterval(input);
  // Without an overlap with the year there is no interval to clip to and no entitlement.
  const segments = covered ? clipAndValidateCoverage(normalized, covered) : normalized;
  const first = segments[0];
  if (first === undefined) {
    throw new AssignmentLeaveLedgerError(
      'INVALID_SEGMENT_COVERAGE',
      'At least one leave segment is required.',
    );
  }

  const differing = segments.some(
    ({ segment }) => !sameBusinessConfiguration(first.segment, segment),
  );
  const policy =
    differing || input.calculationPolicy ? supportedPolicy(input.calculationPolicy) : undefined;
  if (!covered) {
    if (differing) {
      throw new AssignmentLeaveLedgerError(
        'INVALID_SEGMENT_COVERAGE',
        'The employment interval does not overlap the requested ledger year.',
      );
    }
    return calculateLeaveLedger(input, first.segment.rule);
  }

  const basis = policy?.partTimeBasis ?? 'WORKING_DAYS';
  const totalDays = segments.reduce((total, segment) => total + coveredDays(segment), 0);
  const annualDays = segments.reduce(
    (total, segment) =>
      total +
      segment.segment.rule.annualEntitlementDays *
        partTimeRatio(segment.segment, basis) *
        (coveredDays(segment) / totalDays),
    0,
  );
  const rule =
    differing && policy
      ? segmentAt(segments, policyTimestamp(input, policy, covered)).rule
      : first.segment.rule;

  return calculateLeaveLedger(input, rule, prorateEntitlementDays(input, rule, annualDays));
}
