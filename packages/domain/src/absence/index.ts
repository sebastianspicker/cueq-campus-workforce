/** Public entry point for pure absence, entitlement, and leave-ledger calculations. */
export { calculateLeaveLedger } from './leave-ledger.js';
export type {
  LeaveQuotaResult,
  LeaveUsageEntry,
  LeaveAdjustmentEntry,
  LeaveLedgerInput,
  LeaveLedgerResult,
} from './leave-ledger.js';

export {
  isPersonWideAbsence,
  absenceAppliesTo,
  allowsWorkDuringAbsence,
  absenceDayTarget,
} from './rules.js';
