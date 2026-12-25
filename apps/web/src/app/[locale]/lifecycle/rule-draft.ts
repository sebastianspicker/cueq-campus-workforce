export const emptyRule = {
  name: '',
  templateId: '',
  organizationUnitId: '',
  trigger: '' as '' | 'APPOINTMENT_START' | 'APPOINTMENT_END' | 'DATE',
  triggerDate: '',
  offsetDays: '',
  scope: 'PERSON' as 'PERSON' | 'APPOINTMENT',
  maxGapDays: '',
  employmentGroupId: '',
  sourceSystem: '',
};
export type RuleDraft = typeof emptyRule;

function scopeOf({ scope, maxGapDays }: RuleDraft) {
  return {
    scope,
    ...(scope === 'PERSON' && maxGapDays !== '' ? { maxGapDays: Number(maxGapDays) } : {}),
  };
}

/**
 * Leaves out what was not filled in. The date belongs to the fixed-date trigger only; that trigger
 * starts once per appointment, so it has no scope and no gap.
 */
export function ruleBody(draft: RuleDraft) {
  return {
    name: draft.name.trim(),
    templateId: draft.templateId,
    organizationUnitId: draft.organizationUnitId,
    trigger: draft.trigger,
    triggerDate: draft.trigger === 'DATE' ? draft.triggerDate : null,
    offsetDays: Number(draft.offsetDays),
    conditions: {
      ...(draft.trigger === 'DATE' ? {} : scopeOf(draft)),
      ...(draft.employmentGroupId ? { employmentGroupId: draft.employmentGroupId } : {}),
      ...(draft.sourceSystem.trim() ? { sourceSystem: draft.sourceSystem.trim() } : {}),
    },
  };
}
