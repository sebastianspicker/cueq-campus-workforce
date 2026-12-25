/** Resolves effective-dated policy bundles while retaining history for audit and replay. */
import { DEFAULT_BREAK_RULE, type BreakRule } from './rules/break-rules.js';
import { DEFAULT_LEAVE_RULE, type LeaveRule } from './rules/leave-rules.js';
import { DEFAULT_MAX_HOURS_RULE, type MaxHoursRule } from './rules/max-hours-rules.js';
import { DEFAULT_REST_RULE, type RestRule } from './rules/rest-rules.js';
import { DEFAULT_SURCHARGE_RULE, type SurchargeRule } from './rules/surcharge-rules.js';

export type PolicyRuleType =
  | 'BREAK_RULE'
  | 'REST_RULE'
  | 'MAX_HOURS_RULE'
  | 'LEAVE_RULE'
  | 'SURCHARGE_RULE';

export type PolicyCatalogRule = BreakRule | RestRule | MaxHoursRule | LeaveRule | SurchargeRule;

/** Strictly parse a UTC date-only value for effective-date comparisons. */
function parseDateOnlyToTimestamp(input: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input)) {
    throw new Error(`Invalid date: ${input}`);
  }
  const date = new Date(`${input}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input) {
    throw new Error(`Invalid date: ${input}`);
  }
  return date.getTime();
}

function inRange(asOf: string, effectiveFrom: string, effectiveTo: string | null): boolean {
  const asOfTs = parseDateOnlyToTimestamp(asOf);
  const fromTs = parseDateOnlyToTimestamp(effectiveFrom);
  if (asOfTs < fromTs) {
    return false;
  }

  if (!effectiveTo) {
    return true;
  }

  return asOfTs <= parseDateOnlyToTimestamp(effectiveTo);
}

export const POLICY_HISTORY: ReadonlyArray<PolicyCatalogRule> = Object.freeze([
  DEFAULT_BREAK_RULE,
  DEFAULT_REST_RULE,
  DEFAULT_MAX_HOURS_RULE,
  DEFAULT_LEAVE_RULE,
  DEFAULT_SURCHARGE_RULE,
]);

/** Return stable version-descending history, optionally restricted to one rule type. */
export function getPolicyHistory(
  type?: PolicyRuleType,
  history: ReadonlyArray<PolicyCatalogRule> = POLICY_HISTORY,
): PolicyCatalogRule[] {
  if (!type) {
    return [...history].sort((a, b) => a.type.localeCompare(b.type) || b.version - a.version);
  }

  return history.filter((entry) => entry.type === type).sort((a, b) => b.version - a.version);
}

/** Resolve the highest active version of each rule type for a specific date. */
export function getActivePolicyBundle(
  asOf: string,
  history: ReadonlyArray<PolicyCatalogRule> = POLICY_HISTORY,
): PolicyCatalogRule[] {
  const grouped = new Map<PolicyRuleType, PolicyCatalogRule[]>();

  for (const entry of history) {
    if (!inRange(asOf, entry.effectiveFrom, entry.effectiveTo)) {
      continue;
    }

    const type = entry.type as PolicyRuleType;
    const entries = grouped.get(type) ?? [];
    entries.push(entry);
    grouped.set(type, entries);
  }

  const resolved: PolicyCatalogRule[] = [];
  for (const [type, entries] of grouped.entries()) {
    const latest = [...entries].sort((a, b) => b.version - a.version)[0];
    if (!latest) {
      throw new Error(`No active policy found for ${type} on ${asOf}`);
    }

    resolved.push(latest);
  }

  return resolved.sort((a, b) => a.type.localeCompare(b.type));
}

/** The rules a working-time calculation needs, one version of each. */
export interface WorkingTimeRules {
  breakRule: BreakRule;
  restRule: RestRule;
  maxHoursRule: MaxHoursRule;
  surchargeRule: SurchargeRule;
}

/** The rules in force on a date; dates before the first version use the first version. */
export function getWorkingTimeRules(
  asOf: string,
  history: ReadonlyArray<PolicyCatalogRule> = POLICY_HISTORY,
): WorkingTimeRules {
  const active = getActivePolicyBundle(asOf, history);
  const rule = <T extends PolicyRuleType>(type: T) => {
    const isType = (entry: PolicyCatalogRule): entry is Extract<PolicyCatalogRule, { type: T }> =>
      entry.type === type;
    const first = history
      .filter(isType)
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || b.version - a.version)[0];
    const found = active.find(isType) ?? (first && asOf < first.effectiveFrom ? first : undefined);
    if (!found) throw new Error(`No active policy found for ${type} on ${asOf}`);
    return found;
  };
  return {
    breakRule: rule('BREAK_RULE'),
    restRule: rule('REST_RULE'),
    maxHoursRule: rule('MAX_HOURS_RULE'),
    surchargeRule: rule('SURCHARGE_RULE'),
  };
}
