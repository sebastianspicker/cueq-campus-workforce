/** Cross-domain result types used by pure core calculations and their API adapters. */
export type RuleViolationSeverity = 'ERROR' | 'WARNING' | 'INFO';

/** Known violation codes emitted by the core domain. */
export type ViolationCode =
  | 'INVALID_INTERVAL'
  | 'BREAK_DEFICIT'
  | 'REST_HOURS_DEFICIT'
  | 'MAX_DAILY_HOURS_EXCEEDED'
  | 'MAX_WEEKLY_HOURS_EXCEEDED'
  | 'ONCALL_REST_DEFICIT'
  | 'INVALID_SHIFT_INTERVAL'
  | 'INVALID_TRANSITION'
  | 'INVALID_CLOSING_TRANSITION'
  | 'CHECKLIST_NOT_GREEN'
  | 'ROLE_FORBIDDEN'
  | 'UNSUPPORTED_ACTION'
  | 'NEGATIVE_WEEKLY_HOURS'
  | 'OVERLAP'
  | 'TIME_EVALUATION_LIMIT_EXCEEDED'
  | 'INVALID_SURCHARGE_WINDOW';

/** Known warning codes emitted by the core domain. */
export type WarningCode =
  | 'MAX_DAILY_HOURS_EXTENDED_RANGE'
  | 'MAX_WEEKLY_HOURS_EXTENDED_RANGE'
  | 'AVERAGE_WEEKLY_HOURS_EXCEEDED';

export interface RuleViolation {
  code: ViolationCode;
  severity: RuleViolationSeverity;
  message: string;
  ruleId?: string;
  ruleName?: string;
  context?: Record<string, unknown>;
}

export interface DomainWarning {
  code: WarningCode | (string & {});
  message: string;
  context?: Record<string, unknown>;
}

export type ChecklistSeverity = 'ERROR' | 'WARNING' | 'INFO';

export type ChecklistStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface ChecklistFinding {
  reason: string;
  message: string;
  personId?: string;
  personName?: string;
  assignmentId?: string;
  bookingId?: string;
  workflowId?: string;
  from?: string;
  to?: string;
  /** Calendar date of the finding, when it is about a day rather than a time. */
  day?: string;
}

export interface ChecklistItem {
  code: string;
  label: string;
  severity: ChecklistSeverity;
  status: ChecklistStatus;
  /** How many cases the item found; `findings` may list only the first of them. */
  count: number;
  details?: string;
  findings?: ChecklistFinding[];
}

export interface AuditEntryDraft {
  id: string;
  timestamp: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends Array<infer U>
    ? ReadonlyArray<DeepReadonly<U>>
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;
