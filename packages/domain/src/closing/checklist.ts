import type { CoreClosingContract } from '../generated/schema-contracts.js';
import type { ChecklistFinding, ChecklistItem, ChecklistSeverity } from '../types.js';

export type ClosingChecklistInput = CoreClosingContract['checklistInput'];

export type ClosingChecklistResult = Omit<CoreClosingContract['checklistOutput'], 'items'> & {
  items: ChecklistItem[];
};

function severityFor(count: number, errorByDefault = false): ChecklistSeverity {
  if (count === 0) {
    return 'INFO';
  }

  return errorByDefault ? 'ERROR' : 'WARNING';
}

function statusFor(count: number): ChecklistItem['status'] {
  return count === 0 ? 'RESOLVED' : 'OPEN';
}

/**
 * Generate a compliance checklist for a monthly closing period.
 *
 * Evaluates missing bookings, gaps, open corrections, leave and overtime, rule violations,
 * long working weeks, roster mismatches, and balance anomalies. Each item is classified as
 * INFO, WARNING, or ERROR to guide the HR review process.
 */
export function generateClosingChecklist(
  input: ClosingChecklistInput,
  findings: Partial<Record<string, ChecklistFinding[]>> = {},
): ClosingChecklistResult {
  const missingTimeAccounts = input.missingTimeAccounts ?? 0;
  const workingTimeWarnings = input.workingTimeWarnings ?? 0;
  const uncoveredDays = input.uncoveredDays ?? 0;
  const earlierOpenBookings = input.earlierOpenBookings ?? 0;
  const unitsWithoutLead = input.unitsWithoutLead ?? 0;
  const accountsOutsidePlan = input.accountsOutsidePlan ?? 0;
  const leaveDaysWorked = input.leaveDaysWorked ?? 0;
  const openOvertimeRequests = input.openOvertimeRequests ?? 0;
  const items: ChecklistItem[] = [
    {
      code: 'MISSING_TIME_ACCOUNTS',
      count: missingTimeAccounts,
      label: 'Missing time accounts',
      severity: severityFor(missingTimeAccounts, true),
      status: statusFor(missingTimeAccounts),
      details: `${missingTimeAccounts} appointments without a complete compatible time-account partition`,
    },
    {
      code: 'TIME_ACCOUNTS_OUTSIDE_PLAN',
      count: accountsOutsidePlan,
      label: 'Time accounts without an appointment',
      severity: severityFor(accountsOutsidePlan),
      status: statusFor(accountsOutsidePlan),
      details: `${accountsOutsidePlan} time accounts without a matching appointment; they are not exported`,
    },
    {
      code: 'MISSING_BOOKINGS',
      count: input.missingBookings,
      label: 'Missing bookings',
      severity: severityFor(input.missingBookings, true),
      status: statusFor(input.missingBookings),
      details: `${input.missingBookings} appointments with no booking and no absence`,
    },
    {
      code: 'UNCOVERED_DAYS',
      count: uncoveredDays,
      label: 'Uncovered working days',
      severity: severityFor(uncoveredDays),
      status: statusFor(uncoveredDays),
      details: `${uncoveredDays} planned working days with no booking and no absence`,
    },
    {
      code: 'WORK_DURING_LEAVE',
      count: leaveDaysWorked,
      label: 'Work during approved absence',
      severity: severityFor(leaveDaysWorked),
      status: statusFor(leaveDaysWorked),
      details: `${leaveDaysWorked} bookings of work on days of approved absence`,
    },
    {
      code: 'BOOKING_GAPS',
      count: input.bookingGaps,
      label: 'Booking gaps',
      severity: severityFor(input.bookingGaps),
      status: statusFor(input.bookingGaps),
      details: `${input.bookingGaps} oversized booking gaps detected`,
    },
    {
      code: 'OPEN_BOOKINGS_BEFORE_PERIOD',
      count: earlierOpenBookings,
      label: 'Open bookings from earlier periods',
      severity: severityFor(earlierOpenBookings),
      status: statusFor(earlierOpenBookings),
      details: `${earlierOpenBookings} bookings from before this period have no end time`,
    },
    {
      code: 'OPEN_CORRECTIONS',
      count: input.openCorrectionRequests,
      label: 'Open correction requests',
      severity: severityFor(input.openCorrectionRequests, true),
      status: statusFor(input.openCorrectionRequests),
      details: `${input.openCorrectionRequests} corrections still open`,
    },
    {
      code: 'OPEN_LEAVE',
      count: input.openLeaveRequests,
      label: 'Open leave requests',
      severity: severityFor(input.openLeaveRequests),
      status: statusFor(input.openLeaveRequests),
      details: `${input.openLeaveRequests} leave approvals pending`,
    },
    {
      code: 'OPEN_OVERTIME',
      count: openOvertimeRequests,
      label: 'Open overtime requests',
      severity: severityFor(openOvertimeRequests),
      status: statusFor(openOvertimeRequests),
      details: `${openOvertimeRequests} overtime approvals pending`,
    },
    {
      code: 'RULE_VIOLATIONS',
      count: input.ruleViolations,
      label: 'Rule violations',
      severity: severityFor(input.ruleViolations, true),
      status: statusFor(input.ruleViolations),
      details: `${input.ruleViolations} unresolved policy ${input.ruleViolations === 1 ? 'violation' : 'violations'}`,
    },
    {
      code: 'WORKING_TIME_WARNINGS',
      count: workingTimeWarnings,
      label: 'Working time to balance',
      severity: severityFor(workingTimeWarnings),
      status: statusFor(workingTimeWarnings),
      details: `${workingTimeWarnings} weeks or averages above the weekly working-time limit`,
    },
    {
      code: 'ROSTER_MISMATCHES',
      count: input.rosterMismatches,
      label: 'Roster mismatches',
      severity: severityFor(input.rosterMismatches),
      status: statusFor(input.rosterMismatches),
      details: `${input.rosterMismatches} plan-vs-actual mismatches`,
    },
    {
      code: 'BALANCE_ANOMALIES',
      count: input.balanceAnomalies,
      label: 'Balance anomalies',
      severity: severityFor(input.balanceAnomalies),
      status: statusFor(input.balanceAnomalies),
      details: `${input.balanceAnomalies} balances outside configured bounds`,
    },
    {
      code: 'NO_UNIT_LEAD',
      count: unitsWithoutLead,
      label: 'Unit without a team lead',
      severity: severityFor(unitsWithoutLead),
      status: statusFor(unitsWithoutLead),
      details: `${unitsWithoutLead} units without a team lead; HR has to sign off for the lead`,
    },
  ];

  return {
    items: items.map((item) => {
      const itemFindings = findings[item.code];
      return itemFindings && itemFindings.length > 0 ? { ...item, findings: itemFindings } : item;
    }),
    hasErrors: items.some((item) => item.severity === 'ERROR' && item.status !== 'RESOLVED'),
  };
}
