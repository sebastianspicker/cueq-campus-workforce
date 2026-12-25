/** The employment group form as people fill it in, and the request made of it. */
export const EMPTY_GROUP = {
  code: '',
  name: '',
  version: '1',
  description: '',
  effectiveFrom: '',
  effectiveTo: '',
  annualEntitlementDays: '',
  fullTimeWeeklyHours: '',
  workDaysPerWeek: '',
  proRataOnEntry: true,
  proRataOnExit: true,
  carryOver: false,
  maxDays: '',
  forfeitureDay: '',
  forfeitureMonth: '',
  partTimeBasis: '',
  carryOverPolicyAt: '',
};
export type GroupDraft = typeof EMPTY_GROUP;

const two = (value: string) => value.padStart(2, '0');

export function groupRequest(draft: GroupDraft) {
  const version = Number(draft.version);
  return {
    code: draft.code.trim(),
    name: draft.name.trim(),
    version,
    // The server notes id, author and time of the rule.
    leavePolicy: {
      type: 'LEAVE_RULE',
      name: draft.name.trim(),
      description: draft.description.trim(),
      version,
      effectiveFrom: draft.effectiveFrom,
      effectiveTo: draft.effectiveTo || null,
      annualEntitlementDays: Number(draft.annualEntitlementDays),
      fullTimeWeeklyHours: Number(draft.fullTimeWeeklyHours),
      workDaysPerWeek: Number(draft.workDaysPerWeek),
      proRataOnEntry: draft.proRataOnEntry,
      proRataOnExit: draft.proRataOnExit,
      // Without a carry-over nothing is left to forfeit; the rule still wants both values.
      carryOver: {
        enabled: draft.carryOver,
        maxDays: draft.carryOver ? Number(draft.maxDays) : 0,
        forfeitureDeadline: draft.carryOver
          ? `${two(draft.forfeitureMonth)}-${two(draft.forfeitureDay)}`
          : '12-31',
      },
      termChanges: {
        proration: 'CALENDAR_DAYS',
        partTimeBasis: draft.partTimeBasis,
        rounding: 'TWO_DECIMALS_AT_TOTAL',
        carryOverPolicyAt: draft.carryOverPolicyAt,
      },
    },
  };
}
