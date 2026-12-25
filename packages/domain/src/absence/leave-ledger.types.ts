export interface LeaveQuotaResult {
  entitlementDays: number;
  carriedOverDays: number;
  forfeitedDays: number;
  remainingDays: number;
}

export interface LeaveUsageEntry {
  /** First day of the leave within the ledger year. */
  date: string;
  days: number;
  /** How many of these days lie after the as-of date although the leave has started. */
  daysAhead?: number;
}

export interface LeaveAdjustmentEntry {
  year: number;
  deltaDays: number;
}

export interface LeaveLedgerInput {
  year: number;
  asOfDate: string;
  workTimeModelWeeklyHours: number;
  employmentStartDate?: string;
  employmentEndDate?: string;
  priorYearCarryOverDays?: number;
  annualLeaveUsage?: LeaveUsageEntry[];
  adjustments?: LeaveAdjustmentEntry[];
}

export interface LeaveLedgerResult extends LeaveQuotaResult {
  usedDays: number;
  /** Recorded days after the as-of date. */
  plannedDays: number;
  carriedOverUsedDays: number;
  carriedOverRemainingDays: number;
  /** Last day on which leave from the carry-over may start; what is left then expires. */
  carryOverDeadline: string;
  adjustmentsDays: number;
  currentYearUsedDays: number;
}
