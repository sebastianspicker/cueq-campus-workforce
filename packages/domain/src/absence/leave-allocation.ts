/** Allocates leave usage to carry-over before current-year entitlement for deterministic balances. */
import { parseDateOrDateTime } from '../calendar/date-parsing.js';
import { roundToTwo } from '../numerical/precision.js';
import type { LeaveUsageEntry } from './leave-ledger.types.js';

export interface CarryOverAllocation {
  carriedOverUsedDays: number;
  carriedOverRemainingDays: number;
  forfeitedDays: number;
}

/**
 * Consume carry-over chronologically and forfeit what no leave started by the deadline claims.
 * Each entry is one leave, dated with its first day: starting it in time is enough (TV-L §26(2)(a)).
 */
export function allocateCarryOverUsage(input: {
  usage: LeaveUsageEntry[];
  asOf: Date;
  deadline: Date;
  carriedOverDays: number;
  carryOverEnabled: boolean;
}): CarryOverAllocation {
  // An overdrawn balance has nothing to consume or forfeit.
  let carryRemaining = Math.max(input.carriedOverDays, 0);
  let carriedOverUsedDays = 0;
  let forfeitedDays = 0;
  let deadlineApplied = false;

  for (const entry of input.usage) {
    if (
      input.carryOverEnabled &&
      !deadlineApplied &&
      parseDateOrDateTime(entry.date) > input.deadline
    ) {
      forfeitedDays = roundToTwo(forfeitedDays + carryRemaining);
      carryRemaining = 0;
      deadlineApplied = true;
    }
    const fromCarry = Math.min(carryRemaining, entry.days);
    carryRemaining = roundToTwo(carryRemaining - fromCarry);
    carriedOverUsedDays = roundToTwo(carriedOverUsedDays + fromCarry);
  }

  if (input.carryOverEnabled && !deadlineApplied && input.asOf > input.deadline) {
    forfeitedDays = roundToTwo(forfeitedDays + carryRemaining);
    carryRemaining = 0;
  }
  return { carriedOverUsedDays, carriedOverRemainingDays: carryRemaining, forfeitedDays };
}
