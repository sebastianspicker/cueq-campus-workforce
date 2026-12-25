/** Applies effective leave rules to annual entitlement and carry-over limits. */
import type { LeaveRule } from '@cueq/policy';
import { roundToTwo } from '../numerical/precision.js';
import type { LeaveLedgerInput } from './leave-ledger.types.js';
import { employmentOverlapsYear, fullMonthsOfEmployment } from './leave-date.js';

/** TV-L §26(1): a fraction of at least half a day counts as a day, a smaller one is dropped. */
function roundLeaveDays(days: number): number {
  return Math.floor(roundToTwo(days) + 0.5);
}

/**
 * The one proration of an annual claim for every ledger path: a twelfth per full month of
 * employment, rounded once per calendar year.
 */
export function prorateEntitlementDays(
  input: Pick<LeaveLedgerInput, 'year' | 'employmentStartDate' | 'employmentEndDate'>,
  rule: LeaveRule,
  annualDays: number,
): number {
  // Each flag controls only its own clamp; no overlap with the year still means no entitlement.
  if (!employmentOverlapsYear(input.year, input.employmentStartDate, input.employmentEndDate)) {
    return 0;
  }
  const months = fullMonthsOfEmployment(
    input.year,
    rule.proRataOnEntry ? input.employmentStartDate : undefined,
    rule.proRataOnExit ? input.employmentEndDate : undefined,
  );
  return roundLeaveDays((annualDays * months) / 12);
}

/** Scale annual entitlement by the weekly-hours fraction and prorate it. */
export function calculateEntitlementDays(input: LeaveLedgerInput, rule: LeaveRule): number {
  const fullTimeWeeklyHours = Number(rule.fullTimeWeeklyHours ?? 39.83);
  const employmentFraction = Math.max(input.workTimeModelWeeklyHours / fullTimeWeeklyHours, 0);
  return prorateEntitlementDays(input, rule, rule.annualEntitlementDays * employmentFraction);
}

/**
 * Limit a carried balance to the policy maximum. An overdrawn balance is owed in full,
 * whether or not the policy carries unused days over.
 */
export function cappedCarryOverDays(input: LeaveLedgerInput, rule: LeaveRule): number {
  const prior = input.priorYearCarryOverDays ?? 0;
  if (prior < 0) return roundToTwo(prior);
  if (!rule.carryOver.enabled) return 0;
  return roundToTwo(Math.min(prior, rule.carryOver.maxDays));
}
