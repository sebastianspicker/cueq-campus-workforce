/** Decides, row by row and without writing, what an HR import changes and what it must leave. */
import type { Role } from '@cueq/database';
import {
  DEFAULT_DAILY_TARGET_HOURS,
  DEFAULT_ORGANIZATION_UNIT,
  DEFAULT_WEEKLY_HOURS,
  DEFAULT_WORK_TIME_MODEL,
  type HrImportIssue,
  type ValidatedHrImportRow,
} from './hr-import-validation.js';

type StoredTerm = {
  id: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  organizationUnitId: string;
  supervisorId: string | null;
  workTimeModelId: string | null;
  weeklyHours: unknown;
  dailyTargetHours: unknown;
  workingDays: number[];
  employmentGroupId: string;
  holidayCalendarId: string;
  recordsTime: boolean;
  policyReferences: unknown;
};

type StoredAppointment = {
  id: string;
  employmentStartDate: Date | null;
  employmentEndDate: Date | null;
  /** Newest first. */
  terms: StoredTerm[];
};

export type StoredPerson = {
  id: string;
  externalId: string | null;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  employmentStartDate: Date | null;
  employmentEndDate: Date | null;
  organizationUnitId: string;
  supervisorId: string | null;
  workTimeModelId: string | null;
  /** Names that a personnel field owns are not the import's to change. */
  personnelFields: Array<{ key: string }>;
  employmentAssignments: StoredAppointment[];
};

type StoredModel = {
  id: string;
  name: string;
  weeklyHours: unknown;
  dailyTargetHours: unknown;
};

export type HrImportSnapshot = {
  people: StoredPerson[];
  units: Array<{ id: string; name: string }>;
  models: StoredModel[];
  lockedPeriods: Array<{ organizationUnitId: string | null; periodStart: Date; periodEnd: Date }>;
  today: Date;
  assignableRoles: ReadonlySet<Role>;
};

type TermChange = {
  assignmentId: string;
  from: Date;
  previous: StoredTerm;
  /** Names still to be resolved to ids; undefined keeps the previous value. */
  unit?: string;
  model?: string;
  supervisor?: string | null;
  weeklyHours?: number;
  dailyTargetHours?: number;
};

export type PersonUpdate = {
  row: ValidatedHrImportRow;
  person: StoredPerson;
  identity: { externalId: string; firstName: string; lastName: string; email: string; role: Role };
  identityChanged: boolean;
  /** Set only for people without an appointment; all others change through terms. */
  record: { unit?: string; model?: string; supervisor?: string | null; endDate?: Date };
  termChange?: TermChange;
  endDate?: { assignmentId: string; date: Date };
};

type PersonCreate = {
  row: ValidatedHrImportRow;
  role: Role;
  unit: string;
  model: string;
  supervisor?: string;
};

export type HrImportPlan = {
  creates: PersonCreate[];
  updates: PersonUpdate[];
  /** Stored people without an appointment, for whom a legacy one is created. */
  adopted: string[];
  unchanged: number;
  unitsToCreate: string[];
  modelsToCreate: Array<{ name: string; weeklyHours: number; dailyTargetHours: number }>;
  issues: HrImportIssue[];
  /** Rows of which nothing is imported. */
  skipped: Set<string>;
};

const day = (date: Date) => date.toISOString().slice(0, 10);
const sameNumber = (left: number, right: unknown) =>
  right !== null && right !== undefined && Math.abs(left - Number(right)) < 0.005;

function byName<T extends { name: string }>(records: T[]) {
  const map = new Map<string, T[]>();
  for (const record of records) {
    const key = record.name.trim();
    map.set(key, [...(map.get(key) ?? []), record]);
  }
  return map;
}

type Planner = {
  snapshot: HrImportSnapshot;
  plan: HrImportPlan;
  byExternalId: Map<string, StoredPerson>;
  byEmail: Map<string, StoredPerson>;
  units: Map<string, Array<{ id: string }>>;
  models: Map<string, StoredModel[]>;
  unitNames: Map<string, string>;
  modelsById: Map<string, StoredModel>;
  /** Staff numbers a supervisor can be named by, with the person id of the stored ones. */
  supervisors: Map<string, string>;
};

function plannerFor(snapshot: HrImportSnapshot): Planner {
  const byExternalId = new Map<string, StoredPerson>();
  const byEmail = new Map<string, StoredPerson>();
  for (const person of snapshot.people) {
    if (person.externalId) byExternalId.set(person.externalId, person);
    byEmail.set(person.email.toLowerCase(), person);
  }
  return {
    snapshot,
    plan: {
      creates: [],
      updates: [],
      adopted: [],
      unchanged: 0,
      unitsToCreate: [],
      modelsToCreate: [],
      issues: [],
      skipped: new Set(),
    },
    byExternalId,
    byEmail,
    units: byName(snapshot.units),
    models: byName(snapshot.models),
    unitNames: new Map(snapshot.units.map((unit) => [unit.id, unit.name.trim()])),
    modelsById: new Map(snapshot.models.map((model) => [model.id, model])),
    supervisors: new Map(),
  };
}

function report({ plan }: Planner, row: ValidatedHrImportRow, code: string, text: string) {
  plan.issues.push({
    externalId: row.externalId,
    code,
    message: `${text} (externalId="${row.externalId}")`,
  });
}

function skip(planner: Planner, row: ValidatedHrImportRow, code: string, text: string) {
  planner.plan.skipped.add(row.externalId);
  report(planner, row, code, text);
}

/** The stored person a row means, null for a new one, undefined when that cannot be told. */
function identify(planner: Planner, row: ValidatedHrImportRow): StoredPerson | null | undefined {
  const idMatch = planner.byExternalId.get(row.externalId);
  const mailMatch = planner.byEmail.get(row.email.toLowerCase());
  if (idMatch && mailMatch && idMatch.id !== mailMatch.id) {
    skip(planner, row, 'IDENTITY_CONFLICT', `HR identity conflict for email="${row.email}".`);
    return undefined;
  }
  if (!idMatch && mailMatch?.externalId && mailMatch.externalId !== row.externalId) {
    skip(
      planner,
      row,
      'IDENTITY_CONFLICT',
      `HR email belongs to another externalId: email="${row.email}" is held by "${mailMatch.externalId}".`,
    );
    return undefined;
  }
  return idMatch ?? mailMatch ?? null;
}

function matchRows(planner: Planner, rows: ValidatedHrImportRow[]) {
  const matched = new Map<ValidatedHrImportRow, StoredPerson | null>();
  const claims = new Map<string, ValidatedHrImportRow[]>();
  for (const row of rows) {
    const person = identify(planner, row);
    if (person === undefined) continue;
    matched.set(row, person);
    if (person) claims.set(person.id, [...(claims.get(person.id) ?? []), row]);
  }
  for (const claimants of claims.values()) {
    if (claimants.length < 2) continue;
    for (const row of claimants) {
      matched.delete(row);
      skip(planner, row, 'IDENTITY_CONFLICT', 'Several HR rows resolve to the same person.');
    }
  }
  return matched;
}

/** The id of the only record with this name; false when the name is ambiguous. */
function resolve(map: Map<string, Array<{ id: string }>>, name: string) {
  const found = map.get(name) ?? [];
  return found.length > 1 ? false : found[0]?.id;
}

function ambiguous(planner: Planner, row: ValidatedHrImportRow, unit?: string, model?: string) {
  const name = [
    unit !== undefined && resolve(planner.units, unit) === false ? unit : undefined,
    model !== undefined && resolve(planner.models, model) === false ? model : undefined,
  ].find((entry) => entry !== undefined);
  if (name === undefined) return false;
  skip(
    planner,
    row,
    'AMBIGUOUS_NAME',
    `More than one record is named "${name}". Rename all but one.`,
  );
  return true;
}

/** A new appointment inside a locked month would change who that month was closed for. */
function locked(
  planner: Planner,
  row: ValidatedHrImportRow,
  unitId: string | undefined,
  start: Date | null,
  end: Date | null,
) {
  const period = planner.snapshot.lockedPeriods.find(
    (candidate) =>
      (candidate.organizationUnitId === null || candidate.organizationUnitId === unitId) &&
      (!start || start <= candidate.periodEnd) &&
      (!end || end.getTime() + 86_400_000 > candidate.periodStart.getTime()),
  );
  if (!period) return false;
  const range = `${day(period.periodStart)} to ${day(period.periodEnd)}`;
  if (!start) {
    skip(
      planner,
      row,
      'START_DATE_REQUIRED',
      `A month is already locked (${range}). Send employmentStartDate for this person.`,
    );
  } else {
    skip(
      planner,
      row,
      'NEW_HIRE_IN_LOCKED_PERIOD',
      `The appointment would start in the locked month ${range}. Reopen the month, then import again.`,
    );
  }
  return true;
}

function roleFor(planner: Planner, row: ValidatedHrImportRow, current?: Role): Role {
  const fallback = current ?? 'EMPLOYEE';
  if (row.role === undefined || row.parsedRole === current) return fallback;
  const { assignableRoles } = planner.snapshot;
  if (assignableRoles.has(row.parsedRole) && (!current || assignableRoles.has(current)))
    return row.parsedRole;
  report(
    planner,
    row,
    'ROLE_NOT_ASSIGNABLE',
    `The import may not change the role from ${current ?? 'none'} to ${row.parsedRole}; it stays ${fallback}. Only roles listed in HR_IMPORT_ASSIGNABLE_ROLES can be given or taken away; have it added there and import again.`,
  );
  return fallback;
}

function planCreate(planner: Planner, row: ValidatedHrImportRow) {
  const unit = row.organizationUnit ?? DEFAULT_ORGANIZATION_UNIT;
  const model = row.workTimeModel ?? DEFAULT_WORK_TIME_MODEL;
  if (ambiguous(planner, row, unit, model)) return;
  const unitId = resolve(planner.units, unit) || undefined;
  const { parsedEmploymentStartDate: start, parsedEmploymentEndDate: end } = row;
  if (locked(planner, row, unitId, start, end)) return;
  planner.plan.creates.push({ row, role: roleFor(planner, row), unit, model });
}

type Stated = Pick<
  TermChange,
  'unit' | 'model' | 'supervisor' | 'weeklyHours' | 'dailyTargetHours'
>;

/** The stated hours, if they are not the ones the term records. */
function changedHours(
  stated: number | undefined,
  recorded: unknown,
  modelHours: unknown,
): number | undefined {
  return stated === undefined || sameNumber(stated, recorded ?? modelHours) ? undefined : stated;
}

/** What the row states differently from one term. Hours count as stated, not as the model's. */
function differences(
  planner: Planner,
  row: ValidatedHrImportRow,
  term: StoredTerm,
  supervisorId: string | null | undefined,
): Stated {
  const model = term.workTimeModelId ? planner.modelsById.get(term.workTimeModelId) : undefined;
  const changed: Stated = {
    unit:
      row.organizationUnit === planner.unitNames.get(term.organizationUnitId)
        ? undefined
        : row.organizationUnit,
    model: row.workTimeModel === model?.name.trim() ? undefined : row.workTimeModel,
    supervisor:
      supervisorId === undefined || supervisorId === term.supervisorId
        ? undefined
        : (row.supervisorExternalId ?? null),
    weeklyHours: changedHours(row.parsedWeeklyHours, term.weeklyHours, model?.weeklyHours),
    dailyTargetHours: changedHours(
      row.parsedDailyTargetHours,
      term.dailyTargetHours,
      model?.dailyTargetHours,
    ),
  };
  return Object.fromEntries(Object.entries(changed).filter(([, value]) => value !== undefined));
}

/** Terms that apply now or later; for someone who has left, the last of each appointment. */
function openTerms(appointments: StoredAppointment[], today: Date): StoredTerm[] {
  const open = appointments.flatMap((appointment) =>
    appointment.terms.filter((term) => !term.effectiveTo || term.effectiveTo > today),
  );
  return open.length ? open : appointments.flatMap((appointment) => appointment.terms.slice(0, 1));
}

function refuseTermChange(
  planner: Planner,
  row: ValidatedHrImportRow,
  running: number,
  fields: string,
) {
  if (running !== 1) {
    skip(
      planner,
      row,
      running ? 'SEVERAL_APPOINTMENTS' : 'NO_CURRENT_APPOINTMENT',
      `${running ? 'Several appointments are' : 'No appointment is'} running, so the import cannot change these fields: ${fields}. Change the appointment in cueq.`,
    );
  } else if (!row.parsedChangeDate) {
    skip(
      planner,
      row,
      'CHANGE_DATE_REQUIRED',
      `These fields differ from the appointment: ${fields}. Send changeDate, the first day the new values apply.`,
    );
  } else {
    skip(
      planner,
      row,
      'CHANGE_DATE_NOT_IN_FUTURE',
      `changeDate ${day(row.parsedChangeDate)} has to be after today. Send a later day or change the appointment in cueq.`,
    );
  }
}

/** null when nothing changes, false when the change cannot be made by import. */
function planTermChange(
  planner: Planner,
  row: ValidatedHrImportRow,
  person: StoredPerson,
  supervisorId: string | null | undefined,
): TermChange | null | false {
  const { today } = planner.snapshot;
  const running = person.employmentAssignments.filter(
    (appointment) => !appointment.employmentEndDate || appointment.employmentEndDate >= today,
  );
  const candidates = openTerms(running.length ? running : person.employmentAssignments, today);
  const from = row.parsedChangeDate;
  const only = running.length === 1 ? running[0] : undefined;
  const atChangeDate =
    from && from > today
      ? only?.terms.find((term) => !term.effectiveFrom || term.effectiveFrom <= from)
      : undefined;
  const unchanged = (term: StoredTerm) =>
    Object.keys(differences(planner, row, term, supervisorId)).length === 0;
  // Without a coming change date, values that are recorded now or planned need no change.
  if (atChangeDate ? unchanged(atChangeDate) : candidates.some(unchanged)) return null;

  if (only && from && atChangeDate) {
    const stated = differences(planner, row, atChangeDate, supervisorId);
    return { assignmentId: only.id, from, previous: atChangeDate, ...stated };
  }
  const [first] = candidates;
  const fields = first ? Object.keys(differences(planner, row, first, supervisorId)) : [];
  refuseTermChange(planner, row, running.length, fields.join(', '));
  return false;
}

const contradicts = (stated: string | undefined, stored: Date | null) =>
  stated !== undefined && stated !== (stored ? day(stored) : null);

/** The end date the row adds, or false when its dates contradict the stored history. */
function statedEndDate(
  planner: Planner,
  row: ValidatedHrImportRow,
  person: StoredPerson,
): Date | null | false {
  const appointments = person.employmentAssignments;
  const only = appointments.length === 1 ? appointments[0] : undefined;
  const start = person.employmentStartDate ?? only?.employmentStartDate ?? null;
  const end = person.employmentEndDate ?? only?.employmentEndDate ?? null;
  if (contradicts(row.employmentStartDate, start)) {
    const text = 'employmentStartDate differs from stored history.';
    skip(planner, row, 'EMPLOYMENT_DATE_DIFFERS', text);
    return false;
  }
  const stated = row.parsedEmploymentEndDate;
  // A side appointment entered in cueq may last longer than the one the feed knows.
  const known = [end, ...appointments.map((appointment) => appointment.employmentEndDate)];
  if (!stated || known.some((date) => !contradicts(row.employmentEndDate, date))) return null;
  // The feed may end an appointment ahead of time, never rewrite or backdate an end.
  if (end || appointments.length > 1 || stated < planner.snapshot.today) {
    const text = 'employmentEndDate differs from stored history. Change the end date in cueq.';
    skip(planner, row, 'EMPLOYMENT_DATE_DIFFERS', text);
    return false;
  }
  return stated;
}

function identityFor(row: ValidatedHrImportRow, person: StoredPerson) {
  const owned = new Set(person.personnelFields.map((field) => field.key));
  return {
    externalId: row.externalId,
    firstName: owned.has('firstName') ? person.firstName : row.firstName,
    lastName: owned.has('lastName') ? person.lastName : row.lastName,
    email: row.email,
    role: person.role,
  };
}

/** undefined also for a supervisor nobody knows: the row then states none. */
function statedSupervisorId(planner: Planner, row: ValidatedHrImportRow) {
  const stated = row.supervisorExternalId;
  return stated ? planner.supervisors.get(stated) : stated;
}

/** Stored people, matched ones under their new staff number, and new people. */
function knownSupervisors(
  planner: Planner,
  matched: ReturnType<typeof matchRows>,
  refused: ReadonlySet<string>,
) {
  const known = new Map<string, string>();
  for (const [row, person] of matched) {
    // A new person's staff number stands for an id that differs from every stored one.
    if (!refused.has(row.externalId)) known.set(row.externalId, person?.id ?? row.externalId);
  }
  for (const [externalId, person] of planner.byExternalId) known.set(externalId, person.id);
  return known;
}

function recordValues(
  planner: Planner,
  row: ValidatedHrImportRow,
  person: StoredPerson,
): PersonUpdate['record'] {
  const model = planner.modelsById.get(person.workTimeModelId ?? '');
  const supervisorId = statedSupervisorId(planner, row);
  const unitName = planner.unitNames.get(person.organizationUnitId);
  return {
    ...(row.organizationUnit !== undefined &&
      unitName !== row.organizationUnit && { unit: row.organizationUnit }),
    ...(row.workTimeModel !== undefined &&
      model?.name.trim() !== row.workTimeModel && { model: row.workTimeModel }),
    ...(supervisorId !== undefined &&
      supervisorId !== person.supervisorId && { supervisor: row.supervisorExternalId ?? null }),
  };
}

/** For someone without an appointment the person record is all there is to change. */
function planRecordChange(
  planner: Planner,
  row: ValidatedHrImportRow,
  person: StoredPerson,
  endDate: Date | null,
): PersonUpdate['record'] | false {
  const record = recordValues(planner, row, person);
  if (endDate) record.endDate = endDate;
  if (ambiguous(planner, row, record.unit, record.model)) return false;
  const unitId = record.unit
    ? resolve(planner.units, record.unit) || undefined
    : person.organizationUnitId;
  const lastDay = person.employmentEndDate ?? record.endDate ?? null;
  return locked(planner, row, unitId, person.employmentStartDate, lastDay) ? false : record;
}

/** The record or term changes of one stored person, or false when the row is refused. */
function planEmploymentChange(
  planner: Planner,
  row: ValidatedHrImportRow,
  person: StoredPerson,
): Pick<PersonUpdate, 'record' | 'termChange' | 'endDate'> | false {
  const stated = statedEndDate(planner, row, person);
  if (stated === false) return false;
  const [appointment] = person.employmentAssignments;
  if (!appointment) {
    const record = planRecordChange(planner, row, person, stated);
    if (record === false) return false;
    planner.plan.adopted.push(person.id);
    return { record };
  }
  const change = planTermChange(planner, row, person, statedSupervisorId(planner, row));
  if (change === false) return false;
  if (change && ambiguous(planner, row, change.unit, change.model)) return false;
  return {
    record: {},
    termChange: change ?? undefined,
    endDate: stated ? { assignmentId: appointment.id, date: stated } : undefined,
  };
}

function planUpdate(planner: Planner, row: ValidatedHrImportRow, person: StoredPerson) {
  const employment = planEmploymentChange(planner, row, person);
  if (!employment) return;
  const identity = { ...identityFor(row, person), role: roleFor(planner, row, person.role) };
  const identityChanged = (['externalId', 'firstName', 'lastName', 'email', 'role'] as const).some(
    (field) => identity[field] !== person[field],
  );
  const update = { row, person, identity, identityChanged, ...employment };
  if (changesSomething(update)) planner.plan.updates.push(update);
  else planner.plan.unchanged += 1;
}

const changesSomething = ({ identityChanged, record, termChange, endDate }: PersonUpdate) =>
  Boolean(identityChanged || termChange || endDate || Object.keys(record).length);

export function planHrImport(
  snapshot: HrImportSnapshot,
  rows: ValidatedHrImportRow[],
): HrImportPlan {
  const plan = draftPlan(snapshot, rows, new Set());
  // Rows are planned before all refusals are known. A refused row must not count as a supervisor.
  return plan.skipped.size ? draftPlan(snapshot, rows, plan.skipped) : plan;
}

function draftPlan(
  snapshot: HrImportSnapshot,
  rows: ValidatedHrImportRow[],
  refused: ReadonlySet<string>,
): HrImportPlan {
  const planner = plannerFor(snapshot);
  const matched = matchRows(planner, rows);
  planner.supervisors = knownSupervisors(planner, matched, refused);
  for (const [row, person] of matched) {
    if (person) planUpdate(planner, row, person);
    else planCreate(planner, row);
  }
  planRecords(planner);
  planSupervisors(planner, [...matched.keys()]);
  return planner.plan;
}

/** A supervisor that is neither stored nor about to be imported is reported and left out. */
function planSupervisors(planner: Planner, rows: ValidatedHrImportRow[]) {
  const { plan, byExternalId } = planner;
  const imported = new Set([
    ...byExternalId.keys(),
    ...plan.creates.map((create) => create.row.externalId),
    ...plan.updates.map((update) => update.identity.externalId),
  ]);
  // One who was refused in the first draft is imported now, but was not known to this plan.
  const available = ({ supervisorExternalId: named }: ValidatedHrImportRow) =>
    !named || (imported.has(named) && planner.supervisors.has(named));
  for (const row of rows) {
    if (plan.skipped.has(row.externalId) || available(row)) continue;
    report(
      planner,
      row,
      'SUPERVISOR_NOT_FOUND',
      `Supervisor externalId not found or not imported: ${row.supervisorExternalId}. The supervisor was left as it is.`,
    );
  }
  for (const create of plan.creates) {
    if (available(create.row)) create.supervisor = create.row.supervisorExternalId ?? undefined;
  }
  for (const update of plan.updates.filter((entry) => !available(entry.row))) {
    delete update.record.supervisor;
    const change = update.termChange;
    if (change?.supervisor) {
      delete change.supervisor;
      // Without another difference there is nothing a new term would say.
      const rest = Object.keys(change).filter(
        (key) => !['assignmentId', 'from', 'previous'].includes(key),
      );
      if (!rest.length) update.termChange = undefined;
    }
  }
  const kept = plan.updates.filter(changesSomething);
  plan.unchanged += plan.updates.length - kept.length;
  plan.updates = kept;
}

type ModelUse = { row: ValidatedHrImportRow; model: string };

/** The hours a new model gets, or false when its rows do not agree on them. */
function newModelHours(planner: Planner, name: string, uses: ModelUse[]) {
  const stated = (key: 'parsedWeeklyHours' | 'parsedDailyTargetHours') => [
    ...new Set(uses.flatMap(({ row }) => row[key] ?? [])),
  ];
  const weekly = stated('parsedWeeklyHours');
  const daily = stated('parsedDailyTargetHours');
  const refuse = (code: string, text: string) => {
    for (const { row } of uses) skip(planner, row, code, text);
    return false as const;
  };
  if (weekly.length > 1 || daily.length > 1)
    return refuse(
      'CONFLICTING_MODEL_HOURS',
      `Work time model "${name}" is new and its rows state different hours. Create it in cueq first.`,
    );
  // A new model needs both hours, or neither for the full-time defaults.
  if (weekly.length !== daily.length)
    return refuse(
      'NEW_MODEL_HOURS_INCOMPLETE',
      `Work time model "${name}" is new. Send both weeklyHours and dailyTargetHours.`,
    );
  return {
    weeklyHours: weekly[0] ?? DEFAULT_WEEKLY_HOURS,
    dailyTargetHours: daily[0] ?? DEFAULT_DAILY_TARGET_HOURS,
  };
}

function planNewModels(planner: Planner) {
  const { plan, models } = planner;
  const uses: ModelUse[] = [
    ...plan.creates.map(({ row, model }) => ({ row, model })),
    ...plan.updates.flatMap(({ row, record, termChange }) => {
      const model = record.model ?? termChange?.model;
      return model === undefined ? [] : [{ row, model }];
    }),
  ];
  for (const name of new Set(uses.map((use) => use.model))) {
    if (models.has(name)) continue;
    const hours = newModelHours(
      planner,
      name,
      uses.filter((use) => use.model === name),
    );
    if (hours) plan.modelsToCreate.push({ name, ...hours });
  }
}

/**
 * Units and models are found by their exact name; missing ones are created. A stored model is
 * never changed: it is shared, and the hours a row states are those of one appointment.
 */
function planRecords(planner: Planner) {
  const { plan, units } = planner;
  planNewModels(planner);
  plan.creates = plan.creates.filter((create) => !plan.skipped.has(create.row.externalId));
  plan.updates = plan.updates.filter((update) => !plan.skipped.has(update.row.externalId));
  plan.unitsToCreate = [
    ...new Set([
      ...plan.creates.map((create) => create.unit),
      ...plan.updates.flatMap((update) => update.record.unit ?? update.termChange?.unit ?? []),
    ]),
  ].filter((name) => !units.has(name));
}
