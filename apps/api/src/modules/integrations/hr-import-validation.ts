/** Parses and validates HR master-data rows before a reconciliation transaction opens. */
import { Role } from '@cueq/database';
import { parseCsvRecords } from '../../platform/serialization/csv/parse-csv.js';
import type { HrMasterRecord } from './hr-master-provider.port.js';

export const DEFAULT_ORGANIZATION_UNIT = 'Unassigned';
export const DEFAULT_WORK_TIME_MODEL = 'Default';
export const DEFAULT_WEEKLY_HOURS = 39.83;
export const DEFAULT_DAILY_TARGET_HOURS = 7.97;
export const MAX_HR_IMPORT_RECORDS = 10_000;

export type ParsedHrImportRow = HrMasterRecord;

/** Why one row, or one part of it, was not imported. */
export type HrImportIssue = { externalId: string; code: string; message: string };

export type ValidatedHrImportRow = ParsedHrImportRow & {
  parsedRole: Role;
  /** Undefined when the row does not state the hours. */
  parsedWeeklyHours?: number;
  parsedDailyTargetHours?: number;
  parsedEmploymentStartDate: Date | null;
  parsedEmploymentEndDate: Date | null;
  parsedChangeDate: Date | null;
};

function parsedRowFromCsv(row: Record<string, string>): ParsedHrImportRow {
  const cell = (key: string) => row[key]?.trim();
  const supervisor = cell('supervisorExternalId');
  return {
    externalId: cell('externalId') ?? '',
    firstName: cell('firstName') ?? '',
    lastName: cell('lastName') ?? '',
    email: cell('email') ?? '',
    role: cell('role'),
    organizationUnit: cell('organizationUnit'),
    workTimeModel: cell('workTimeModel'),
    weeklyHours: cell('weeklyHours') || undefined,
    dailyTargetHours: cell('dailyTargetHours') || undefined,
    // A blank cell removes the supervisor, an absent column keeps the stored one.
    supervisorExternalId: supervisor === '' ? null : supervisor,
    employmentStartDate: cell('employmentStartDate') || undefined,
    employmentEndDate: cell('employmentEndDate') || undefined,
    changeDate: cell('changeDate') || undefined,
  };
}

function hasRequiredIdentity(row: ParsedHrImportRow): boolean {
  return Boolean(row.externalId && row.email && row.firstName && row.lastName);
}

function parseHours(value: string | undefined, most: number): number | null | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return parsed >= 0 && parsed <= most ? parsed : null;
}

function toRole(input: string): Role | null {
  const normalized = input.toUpperCase();
  return normalized in Role ? Role[normalized as keyof typeof Role] : null;
}

function parseEmploymentDate(value: string | undefined): Date | null | false {
  if (value === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value
    ? false
    : parsed;
}

function validateRow(row: ParsedHrImportRow): ValidatedHrImportRow | HrImportIssue {
  const fail = (code: string, message: string) => ({
    externalId: row.externalId,
    code,
    message,
  });
  const forRow = `for externalId="${row.externalId}".`;
  if (!hasRequiredIdentity(row)) {
    return fail('MISSING_FIELDS', `Missing required fields ${forRow}`);
  }
  const blank = (['role', 'organizationUnit', 'workTimeModel'] as const).find(
    (key) => row[key] === '',
  );
  if (blank) {
    return fail('BLANK_VALUE', `The ${blank} cell is empty ${forRow} Fill it or drop the column.`);
  }

  const parsedWeeklyHours = parseHours(row.weeklyHours, 168);
  const parsedDailyTargetHours = parseHours(row.dailyTargetHours, 24);
  if (parsedWeeklyHours === null) return fail('INVALID_HOURS', `Invalid weeklyHours ${forRow}`);
  if (parsedDailyTargetHours === null) {
    return fail('INVALID_HOURS', `Invalid dailyTargetHours ${forRow}`);
  }

  const parsedRole = toRole(row.role ?? 'EMPLOYEE');
  if (parsedRole === null) return fail('UNSUPPORTED_ROLE', `Unsupported HR role: ${row.role}`);

  const parsedEmploymentStartDate = parseEmploymentDate(row.employmentStartDate);
  const parsedEmploymentEndDate = parseEmploymentDate(row.employmentEndDate);
  const parsedChangeDate = parseEmploymentDate(row.changeDate);
  if (parsedEmploymentStartDate === false) {
    return fail('INVALID_DATE', `Invalid employmentStartDate ${forRow}`);
  }
  if (parsedEmploymentEndDate === false) {
    return fail('INVALID_DATE', `Invalid employmentEndDate ${forRow}`);
  }
  if (parsedChangeDate === false) return fail('INVALID_DATE', `Invalid changeDate ${forRow}`);
  if (
    parsedEmploymentStartDate &&
    parsedEmploymentEndDate &&
    parsedEmploymentEndDate < parsedEmploymentStartDate
  ) {
    return fail('INVALID_DATE', `employmentEndDate precedes employmentStartDate ${forRow}`);
  }

  return {
    ...row,
    parsedRole,
    parsedWeeklyHours,
    parsedDailyTargetHours,
    parsedEmploymentStartDate,
    parsedEmploymentEndDate,
    parsedChangeDate,
  };
}

/** Which row of two is meant cannot be told, so neither is imported. */
function duplicateIssues(rows: ParsedHrImportRow[]): Map<ParsedHrImportRow, HrImportIssue> {
  const issues = new Map<ParsedHrImportRow, HrImportIssue>();
  for (const [key, label] of [
    ['externalId', 'externalId'],
    ['email', 'email'],
  ] as const) {
    const seen = new Map<string, ParsedHrImportRow>();
    for (const row of rows) {
      const value = key === 'email' ? row.email.toLowerCase() : row.externalId;
      if (!value) continue;
      const first = seen.get(value);
      if (!first) {
        seen.set(value, row);
        continue;
      }
      for (const duplicate of [first, row]) {
        issues.set(duplicate, {
          externalId: duplicate.externalId,
          code: 'DUPLICATE_IN_FEED',
          message: `Duplicate ${label} in batch: "${row[key]}".`,
        });
      }
    }
  }
  return issues;
}

/** The people whose stated supervisors lead back to themselves. */
function supervisorCycleMembers(rows: ValidatedHrImportRow[]): Set<string> {
  const byExternalId = new Map(rows.map((row) => [row.externalId, row]));
  const done = new Set<string>();
  const members = new Set<string>();
  for (const row of rows) {
    const path: string[] = [];
    const pathIndexes = new Map<string, number>();
    let currentId: string | null | undefined = row.externalId;
    while (currentId && byExternalId.has(currentId) && !done.has(currentId)) {
      const index = pathIndexes.get(currentId);
      if (index !== undefined) {
        for (const member of path.slice(index)) members.add(member);
        break;
      }
      pathIndexes.set(currentId, path.length);
      path.push(currentId);
      currentId = byExternalId.get(currentId)?.supervisorExternalId;
    }
    for (const id of path) done.add(id);
  }
  return members;
}

export function parseHrImportCsv(csv: string): ParsedHrImportRow[] {
  const { rows } = parseCsvRecords(csv);
  return rows.map(parsedRowFromCsv);
}

/** `rows` are the importable ones; every other row, or refused supervisor link, has an issue. */
export function validateHrImportRows(input: ParsedHrImportRow[]): {
  rows: ValidatedHrImportRow[];
  issues: HrImportIssue[];
  errors: string[];
} {
  const result = (rows: ValidatedHrImportRow[], issues: HrImportIssue[]) => ({
    rows,
    issues,
    errors: issues.map((issue) => issue.message),
  });
  if (input.length > MAX_HR_IMPORT_RECORDS) {
    const message = `HR import exceeds the maximum of ${MAX_HR_IMPORT_RECORDS} records.`;
    return result([], [{ externalId: '', code: 'TOO_MANY_RECORDS', message }]);
  }
  const issues: HrImportIssue[] = [];
  const duplicates = duplicateIssues(input);
  let rows: ValidatedHrImportRow[] = [];

  for (const row of input) {
    const validated = validateRow(row);
    if ('code' in validated) issues.push(validated);
    else if (duplicates.has(row)) issues.push(duplicates.get(row) as HrImportIssue);
    else rows.push(validated);
  }

  const cyclic = supervisorCycleMembers(rows);
  rows = rows.map((row) => {
    if (!cyclic.has(row.externalId)) return row;
    issues.push({
      externalId: row.externalId,
      code: 'SUPERVISOR_CYCLE',
      message: `Supervisor cycle detected for externalId="${row.externalId}".`,
    });
    return { ...row, supervisorExternalId: undefined };
  });

  return result(rows, issues);
}
