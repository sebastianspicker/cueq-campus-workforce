/** Builds the localized text shown for a failed API request. */
import type { SafeApiErrorPayload } from '@cueq/contracts';

export type ApiErrorTranslator = (key: string) => string;

/** Localized sentences for the three ways a request can fail. */
export interface ApiErrorTexts {
  response: (status: number, payload: SafeApiErrorPayload | null) => string;
  network: string;
  contract: string;
}

/** API error codes with their own message under `app.apiErrors.codes`. */
const LOCALIZED_CODES = new Set([
  'ABSENCE_ALREADY_STARTED',
  'ABSENCE_CHANGED',
  'ABSENCE_CHANGE_PENDING',
  'ABSENCE_CONFLICT',
  'ASSIGNMENT_NOT_EFFECTIVE',
  'ASSIGNMENT_REQUIRED',
  'ASSIGNMENT_WITHOUT_TERMS',
  'BOOKING_ALREADY_ENDED',
  'BOOKING_END_NEEDS_CORRECTION',
  'BOOKING_NEEDS_REQUEST',
  'BOOKING_NOT_STARTED',
  'CAPABILITY_GRANT_EXISTS',
  'CAPABILITY_REQUIRED',
  'CLOSING_ALREADY_EXPORTED',
  'BOOKING_IN_FUTURE',
  'CLOSING_CORRECTION_BOOKING_ALLOCATED',
  'CLOSING_CORRECTION_OUTDATED',
  'CLOSING_CORRECTION_OWN_RECORD',
  'CLOSING_EXPORT_CHANGED',
  'CLOSING_LEAD_OVERRIDE_REASON_REQUIRED',
  'CLOSING_PERIOD_IN_USE',
  'CLOSING_PERIOD_LOCKED',
  'CLOSING_SECOND_APPROVER_REQUIRED',
  'DAILY_WORKING_TIME_EXCEEDED',
  'DATABASE_BUSY',
  'DEFAULT_CAPABILITY_ENABLED',
  'DEPLOYMENT_BOOKING_ALLOCATED',
  'DEPLOYMENT_BOOKING_OVERLAP',
  'DEPLOYMENT_TIME_TYPE_MISSING',
  'DOCUMENT_CHANGED',
  'DOCUMENT_WITHDRAWN',
  'EMPLOYMENT_CHANGED',
  'END_DATE_CONFLICTS',
  'HOLIDAY_CALENDAR_INCOMPLETE',
  'HR_FIELD_ALREADY_OWNED',
  'HR_IMPORT_EMPTY',
  'HR_IMPORT_VALIDATION_FAILED',
  'HR_RECONCILIATION_CONFLICT',
  'IDENTITY_PROVIDER_UNAVAILABLE',
  'LEAVE_CALCULATION_POLICY_CONFLICT',
  'LEAVE_CALCULATION_POLICY_INVALID',
  'LEAVE_POLICY_INVALID',
  'LEAVE_WEEKLY_HOURS_REQUIRED',
  'LIFECYCLE_INSTANCE_CANCELLED',
  'LIFECYCLE_INSTANCE_COMPLETE',
  'LIFECYCLE_RESPONSIBLE_MISSING',
  'LIFECYCLE_TEMPLATE_INACTIVE',
  'MISSING_BOOKING_OVERLAP',
  'MISSING_TIME_ACCOUNTS',
  'ONCALL_ABSENCE_CONFLICT',
  'ONCALL_DEPLOYMENT_OVERLAP',
  'ONCALL_ROTATION_OVERLAP',
  'ONCALL_ROTATION_STARTED',
  'OPENING_VALUES_LOCKED',
  'OVERTIME_ALREADY_APPROVED',
  'OWN_CAPABILITY_GRANT',
  'OWN_EMPLOYMENT_CHANGE',
  'PARENT_PROJECT_ARCHIVED',
  'PROJECT_ARCHIVED',
  'PROJECT_HAS_OPEN_SUBPROJECTS',
  'RECORD_ALREADY_EXISTS',
  'RELATIONSHIP_ALREADY_ENDED',
  'RELATIONSHIP_EXISTS',
  'ROSTER_CHANGE_REASON_REQUIRED',
  'ROSTER_EMPTY',
  'ROSTER_HAS_BOOKINGS',
  'ROSTER_NOT_DELETABLE',
  'ROSTER_PUBLISH_CONFLICTS',
  'SHIFT_ALREADY_STARTED',
  'SHIFT_SWAP_ALREADY_ANSWERED',
  'SHIFT_SWAP_ALREADY_WORKED',
  'SHIFT_SWAP_CONSENT_MISSING',
  'SHIFT_TOO_LONG',
  'SICK_TOO_FAR_BACK',
  'SIGN_IN_UNAVAILABLE',
  'TASK_GROUP_SIZE',
  'TERMINAL_ALREADY_REGISTERED',
  'TERMINAL_NOT_REGISTERED',
  'TERM_CONFLICTS',
  'TERM_GAP',
  'TERM_NOT_LAST',
  'TERM_RECORDED_IN_CLOSED_MONTH',
  'TIME_ACCOUNT_HAS_OVERTIME',
  'TIME_ACCOUNT_PARTIAL_DAY_POLICY_REQUIRED',
  'TIME_ACCOUNT_RECONCILIATION_REQUIRED',
  'TIME_ACCOUNT_SCHEDULE_REQUIRED',
  'TIME_THRESHOLDS_CHANGED',
  'TIME_THRESHOLD_MONTH_LOCKED',
  'TIME_TYPE_CODE_TAKEN',
  'TIME_TYPE_INACTIVE',
  'TIME_TYPE_REQUIRED',
  'WORKFLOW_ALREADY_DECIDED',
  'WORKFLOW_HANDED_OVER',
  'WORKFLOW_POLICY_CHANGED',
  'WRITE_CONFLICT',
]);

function statusKey(status: number): string {
  if (status === 400) return 'badRequest';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'notFound';
  if (status === 409) return 'conflict';
  if (status === 413) return 'payloadTooLarge';
  if (status === 422) return 'unprocessable';
  if (status === 429) return 'tooManyRequests';
  if (status >= 500) return 'server';
  return 'other';
}

function summaryKey(status: number, code: string | undefined): string {
  if (code && LOCALIZED_CODES.has(code)) return `codes.${code}`;
  if (code?.endsWith('_IN_PROGRESS')) return 'codes.writeInProgress';
  if (code?.endsWith('_CHANGED')) return 'codes.changedConcurrently';
  return `status.${statusKey(status)}`;
}

/** The server's English detail is only shown when no own sentence exists for its code. */
export function describeApiError(
  t: ApiErrorTranslator,
  status: number,
  payload: SafeApiErrorPayload | null,
): string {
  const key = summaryKey(status, payload?.code);
  const summary = t(key);
  const detail = payload?.message.trim();
  return detail && key.startsWith('status.') && status < 500 && ![401, 403].includes(status)
    ? `${summary}: ${detail}`
    : `${summary}.`;
}

export function apiErrorTexts(t: ApiErrorTranslator): ApiErrorTexts {
  return {
    response: (status, payload) => describeApiError(t, status, payload),
    network: t('network'),
    contract: t('contract'),
  };
}
