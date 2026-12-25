import {
  WorkflowTypeSchema,
  type WorkflowDelegationCandidate,
  type WorkflowDelegationRule,
  type WorkflowType,
} from '@cueq/contracts';
import {
  addCalendarDays,
  berlinInstant,
  berlinToday,
} from '../../../shared/time/calendar-defaults';

export const KINDS = WorkflowTypeSchema.options;

type SubstitutionState = 'running' | 'planned' | 'ended' | 'off';
const ORDER: SubstitutionState[] = ['running', 'planned', 'off', 'ended'];

/** Rules that differ only in the kind of request, shown and changed as one. */
export interface Substitution {
  key: string;
  ids: string[];
  who: string | null;
  by: string | null;
  /** Null when one rule covers every kind. */
  kinds: WorkflowType[] | null;
  activeFrom: string;
  activeTo: string | null;
  state: SubstitutionState;
}

function stateOf(rule: WorkflowDelegationRule, now: Date): SubstitutionState {
  if (!rule.isActive) return 'off';
  if (rule.activeTo && Date.parse(rule.activeTo) < now.getTime()) return 'ended';
  return Date.parse(rule.activeFrom) > now.getTime() ? 'planned' : 'running';
}

export function substitutions(rules: WorkflowDelegationRule[], now: Date): Substitution[] {
  const entries = new Map<string, Substitution>();
  for (const rule of rules) {
    const key = [
      rule.delegatorId,
      rule.delegateId,
      rule.activeFrom,
      rule.activeTo,
      rule.isActive,
    ].join('|');
    const entry = entries.get(key) ?? {
      key,
      ids: [],
      who: rule.delegatorName,
      by: rule.delegateName,
      kinds: [],
      activeFrom: rule.activeFrom,
      activeTo: rule.activeTo,
      state: stateOf(rule, now),
    };
    entry.ids.push(rule.id);
    entry.kinds = rule.workflowType && entry.kinds ? [...entry.kinds, rule.workflowType] : null;
    entries.set(key, entry);
  }
  return [...entries.values()].sort(
    (a, b) =>
      ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.activeFrom.localeCompare(a.activeFrom),
  );
}

/** The Berlin day an instant belongs to. */
export function firstDay(activeFrom: string): string {
  return berlinToday(new Date(activeFrom));
}

/** The last day that counts; an end at midnight belongs to the day before. */
export function lastDayOf(activeTo: string): string {
  return berlinToday(new Date(Date.parse(activeTo) - 1));
}

/** Whole Berlin days; the API counts the end instant itself as still covered. */
export function period(from: string, to: string) {
  const end = Date.parse(berlinInstant(addCalendarDays(to, 1), '00:00')) - 1;
  return { activeFrom: berlinInstant(from, '00:00'), activeTo: new Date(end).toISOString() };
}

export type Candidates = Record<WorkflowType | 'ALL', WorkflowDelegationCandidate[]>;

/** Who can be offered: anyone for some kind, or only people who may decide every chosen kind. */
export function offeredPeople(candidates: Candidates, kinds: WorkflowType[] | null) {
  const everyone = new Map(
    [candidates.ALL, ...KINDS.map((kind) => candidates[kind])].flat().map((one) => [one.id, one]),
  );
  return [...everyone.values()]
    .filter((one) => (kinds ?? []).every((kind) => has(candidates[kind], one.id)))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

function has(people: WorkflowDelegationCandidate[], id: string) {
  return people.some((one) => one.id === id);
}

/**
 * The kinds to write one rule each for; `[undefined]` is the single rule for everything, which the
 * API only accepts for HR and administrators.
 */
export function ruleKinds(
  candidates: Candidates,
  delegateId: string,
  kinds: WorkflowType[] | null,
): Array<WorkflowType | undefined> {
  if (kinds) return kinds;
  if (has(candidates.ALL, delegateId)) return [undefined];
  return KINDS.filter((kind) => has(candidates[kind], delegateId));
}

/**
 * The kinds that stay ticked after saving rule by rule stopped: those saved already would be entered
 * twice by the next attempt.
 */
export function kindsLeft(
  planned: Array<WorkflowType | undefined>,
  saved: number,
  kinds: WorkflowType[] | null,
): WorkflowType[] | null {
  return saved ? planned.slice(saved).flatMap((kind) => kind ?? []) : kinds;
}
