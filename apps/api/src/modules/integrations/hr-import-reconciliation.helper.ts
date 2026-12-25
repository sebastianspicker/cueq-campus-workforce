/** Performs transaction-local HR master-data reconciliation and run finalization. */
import { HttpException } from '@nestjs/common';
import {
  Prisma,
  Role,
  WorkTimeModelType,
  reconcileLegacyEmployment,
  type EmploymentTerm,
} from '@cueq/database';
import {
  berlinToday,
  currentStaffWhere,
  utcSql,
} from '../../application/authorization/current-staff.js';
import type { AuditHelper } from '../audit/public.js';
import { termData, type EmploymentManagementService, type TermInput } from '../people/public.js';
import {
  lockPersonWritesWaiting,
  lockEmploymentPopulationWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { forEachHrImportBatch } from './hr-import-batching.js';
import {
  planHrImport,
  type HrImportPlan,
  type HrImportSnapshot,
  type PersonUpdate,
} from './hr-import-plan.js';
import type { HrImportIssue, ValidatedHrImportRow } from './hr-import-validation.js';

type HrImportTransaction = Prisma.TransactionClient;

export type HrImportDependencies = {
  employment: Pick<EmploymentManagementService, 'prepareTerm' | 'writeTerm' | 'endAppointment'>;
  auditHelper: Pick<AuditHelper, 'appendAuditMany'>;
};

export type HrImportRunSummary = {
  source: 'FILE' | 'API';
  sourceFile: string | null;
  totalRows: number;
  createdRows: number;
  updatedRows: number;
  unchangedRows: number;
  skippedRows: number;
  errorCount: number;
  errors: string[];
  issues: HrImportIssue[];
  /** People who got a new dated term, and those of them whose planning HR should check. */
  termsAppended: string[];
  reviewRequired: string[];
  /** Current staff with a staff number that the feed did not contain; nothing is changed for them. */
  missingFromFeed: { count: number; externalIds: string[] };
  supervisorsWithoutApprovalRole: string[];
};

const ACTOR_ID = 'system:hr-import';
const CHANGE_REASON = 'HR master data import';
/** May be granted by the source unless HR_IMPORT_ASSIGNABLE_ROLES says otherwise. */
const DEFAULT_ASSIGNABLE_ROLES = 'EMPLOYEE,TEAM_LEAD,SHIFT_PLANNER';
const LEAVE_APPROVER_ROLES = new Set<Role>([Role.TEAM_LEAD, Role.HR, Role.ADMIN]);
const LISTED_MISSING_PEOPLE = 500;

/** For ids and records that the plan has already established. */
function known<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('HR import plan refers to a record that is missing.');
  return value;
}

function assignableRoles(): Set<Role> {
  const configured = process.env.HR_IMPORT_ASSIGNABLE_ROLES?.trim() || DEFAULT_ASSIGNABLE_ROLES;
  const names = configured.split(',').map((name) => name.trim().toUpperCase());
  return new Set(Object.values(Role).filter((role) => names.includes(role)));
}

async function loadSnapshot(
  tx: HrImportTransaction,
  rows: ValidatedHrImportRow[],
): Promise<HrImportSnapshot> {
  const externalIds = new Set<string>();
  const emails = new Set<string>();
  for (const row of rows) {
    externalIds.add(row.externalId);
    emails.add(row.email);
    if (row.supervisorExternalId) externalIds.add(row.supervisorExternalId);
  }

  const people = await tx.person.findMany({
    where: {
      OR: [
        { externalId: { in: [...externalIds] } },
        { email: { in: [...emails], mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      externalId: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      employmentStartDate: true,
      employmentEndDate: true,
      organizationUnitId: true,
      supervisorId: true,
      workTimeModelId: true,
      personnelFields: {
        where: { key: { in: ['firstName', 'lastName'] } },
        select: { key: true },
      },
      employmentAssignments: {
        include: {
          terms: { orderBy: [{ effectiveFrom: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }] },
        },
      },
    },
  });
  const units = await tx.organizationUnit.findMany({ select: { id: true, name: true } });
  const models = await tx.workTimeModel.findMany({
    select: { id: true, name: true, weeklyHours: true, dailyTargetHours: true },
  });
  const lockedPeriods = await tx.closingPeriod.findMany({
    where: { status: { not: 'OPEN' } },
    select: { organizationUnitId: true, periodStart: true, periodEnd: true },
    orderBy: { periodStart: 'desc' },
  });

  return {
    people,
    units,
    models,
    lockedPeriods,
    today: berlinToday(new Date()),
    assignableRoles: assignableRoles(),
  };
}

/** Creates missing units and models and returns how names and models stand afterwards. */
async function writeRecords(
  tx: HrImportTransaction,
  snapshot: HrImportSnapshot,
  plan: HrImportPlan,
) {
  const unitIds = new Map(snapshot.units.map((unit) => [unit.name.trim(), unit.id]));
  await forEachHrImportBatch(plan.unitsToCreate, async (batch) => {
    const created = await tx.organizationUnit.createManyAndReturn({
      data: batch.map((name) => ({ name })),
      select: { id: true, name: true },
    });
    for (const unit of created) unitIds.set(unit.name, unit.id);
  });

  const models = new Map(snapshot.models.map((model) => [model.id, { ...model }]));
  const modelIds = new Map(snapshot.models.map((model) => [model.name.trim(), model.id]));
  await forEachHrImportBatch(plan.modelsToCreate, async (batch) => {
    const created = await tx.workTimeModel.createManyAndReturn({
      data: batch.map((model) => ({
        ...model,
        type: WorkTimeModelType.FLEXTIME,
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      })),
      select: { id: true, name: true, weeklyHours: true, dailyTargetHours: true },
    });
    for (const model of created) {
      models.set(model.id, model);
      modelIds.set(model.name, model.id);
    }
  });
  return { unitIds, modelIds, models };
}

type Records = Awaited<ReturnType<typeof writeRecords>>;

async function createPeople(tx: HrImportTransaction, plan: HrImportPlan, records: Records) {
  const createdIds = new Map<string, string>();
  const data = plan.creates.map(({ row, role, unit, model }) => ({
    externalId: row.externalId,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    role,
    organizationUnitId: known(records.unitIds.get(unit)),
    workTimeModelId: known(records.modelIds.get(model)),
    employmentStartDate: row.parsedEmploymentStartDate,
    employmentEndDate: row.parsedEmploymentEndDate,
  }));
  await forEachHrImportBatch(data, async (batch) => {
    const created = await tx.person.createManyAndReturn({
      data: [...batch],
      select: { id: true, externalId: true },
    });
    for (const person of created) {
      if (person.externalId) createdIds.set(person.externalId, person.id);
    }
  });
  return createdIds;
}

async function updatePeople(tx: HrImportTransaction, updates: PersonUpdate[], records: Records) {
  const changed = updates.filter(
    ({ identityChanged, record }) => identityChanged || Object.keys(record).length > 0,
  );
  await forEachHrImportBatch(changed, async (batch) => {
    const values = batch.map(({ person, identity, record }) => {
      const unitId = record.unit === undefined ? null : known(records.unitIds.get(record.unit));
      const modelId = record.model === undefined ? null : known(records.modelIds.get(record.model));
      const endDate = record.endDate ? utcSql(record.endDate) : Prisma.sql`NULL`;
      return Prisma.sql`(
        ${person.id}, ${identity.externalId}, ${identity.firstName}, ${identity.lastName},
        ${identity.email}, ${identity.role}::"Role", ${unitId}::text, ${modelId}::text,
        ${endDate}::timestamp
      )`;
    });
    await tx.$executeRaw(Prisma.sql`
      UPDATE "persons" AS person SET
        "externalId" = data.external_id,
        "firstName" = CASE WHEN EXISTS (SELECT 1 FROM personnel_fields f WHERE f."personId" = person.id AND f.key = 'firstName') THEN person."firstName" ELSE data.first_name END,
        "lastName" = CASE WHEN EXISTS (SELECT 1 FROM personnel_fields f WHERE f."personId" = person.id AND f.key = 'lastName') THEN person."lastName" ELSE data.last_name END,
        "email" = data.email,
        "role" = data.role,
        "organizationUnitId" = COALESCE(data.organization_unit_id, person."organizationUnitId"),
        "workTimeModelId" = COALESCE(data.work_time_model_id, person."workTimeModelId"),
        "employmentEndDate" = COALESCE(data.end_date, person."employmentEndDate"),
        "updatedAt" = ${utcSql(new Date())}
      FROM (VALUES ${Prisma.join(values)}) AS data(
        id, external_id, first_name, last_name, email, role,
        organization_unit_id, work_time_model_id, end_date
      )
      WHERE person."id" = data.id
    `);
  });
}

/** Links only the rows that name a supervisor or clear one; all others keep theirs. */
async function linkSupervisors(
  tx: HrImportTransaction,
  links: Array<{ personId: string; supervisorId: string | null }>,
) {
  await forEachHrImportBatch(links, async (batch) => {
    const values = batch.map(
      ({ personId, supervisorId }) => Prisma.sql`(${personId}::text, ${supervisorId}::text)`,
    );
    await tx.$executeRaw(Prisma.sql`
      UPDATE "persons" AS person SET
        "supervisorId" = data.supervisor_id,
        "updatedAt" = ${utcSql(new Date())}
      FROM (VALUES ${Prisma.join(values)}) AS data(id, supervisor_id)
      WHERE person."id" = data.id
    `);
  });
}

/** A first appointment starts with the hours of its model; a row that states its own wins. */
async function writeStatedHours(
  tx: HrImportTransaction,
  people: Array<{ personId: string; row: ValidatedHrImportRow }>,
) {
  const stated = people.filter(
    ({ row }) => row.parsedWeeklyHours !== undefined || row.parsedDailyTargetHours !== undefined,
  );
  await forEachHrImportBatch(stated, async (batch) => {
    const values = batch.map(
      ({ personId, row }) =>
        Prisma.sql`(${personId}::text, ${row.parsedWeeklyHours ?? null}::numeric, ${row.parsedDailyTargetHours ?? null}::numeric)`,
    );
    await tx.$executeRaw(Prisma.sql`
      UPDATE employment_terms AS term SET
        "weeklyHours" = COALESCE(data.weekly_hours, term."weeklyHours"),
        "dailyTargetHours" = COALESCE(data.daily_target_hours, term."dailyTargetHours")
      FROM (VALUES ${Prisma.join(values)}) AS data(person_id, weekly_hours, daily_target_hours)
      JOIN employment_assignments appointment ON appointment."personId" = data.person_id
      WHERE term."assignmentId" = appointment.id
    `);
  });
}

function refusal(externalId: string, error: unknown): HrImportIssue {
  if (!(error instanceof HttpException)) throw error;
  const response = error.getResponse();
  const code =
    typeof response === 'object' && 'code' in response ? String(response.code) : 'CHANGE_REFUSED';
  return { externalId, code, message: `${error.message} (externalId="${externalId}")` };
}

/** The new term is the previous one with the stated values replaced. */
function termFor(
  update: PersonUpdate,
  records: Records,
  personIds: (externalId: string) => string | undefined,
) {
  const change = known(update.termChange);
  const { previous } = change;
  const appointment = known(
    update.person.employmentAssignments.find((entry) => entry.id === change.assignmentId),
  );
  const workTimeModelId =
    change.model === undefined
      ? previous.workTimeModelId
      : known(records.modelIds.get(change.model));
  const model = workTimeModelId ? records.models.get(workTimeModelId) : undefined;
  const fromModel = change.model !== undefined;
  const hours = (stated: number | undefined, kept: unknown, modelHours: unknown) =>
    Number(stated ?? (fromModel ? (modelHours ?? kept) : (kept ?? modelHours)) ?? Number.NaN);
  const weeklyHours = hours(change.weeklyHours, previous.weeklyHours, model?.weeklyHours);
  const dailyTargetHours = hours(
    change.dailyTargetHours,
    previous.dailyTargetHours,
    model?.dailyTargetHours,
  );
  // The bounds of CreateEmploymentTermSchema.
  if (!(weeklyHours > 0 && weeklyHours <= 168 && dailyTargetHours >= 0 && dailyTargetHours <= 24))
    throw new HttpException(
      {
        code: 'INVALID_HOURS',
        message: 'Send weeklyHours from 1 to 168 and dailyTargetHours up to 24.',
      },
      400,
    );
  const end = update.endDate?.date ?? appointment.employmentEndDate;
  const input: TermInput = {
    effectiveFrom: change.from.toISOString(),
    effectiveTo: end ? new Date(end.getTime() + 86_400_000).toISOString() : null,
    organizationUnitId:
      change.unit === undefined
        ? previous.organizationUnitId
        : known(records.unitIds.get(change.unit)),
    supervisorId:
      change.supervisor === undefined
        ? previous.supervisorId
        : change.supervisor === null
          ? null
          : known(personIds(change.supervisor)),
    workTimeModelId,
    weeklyHours,
    dailyTargetHours,
    workingDays: previous.workingDays,
    employmentGroupId: previous.employmentGroupId,
    holidayCalendarId: previous.holidayCalendarId,
    recordsTime: previous.recordsTime,
    policyReferences: previous.policyReferences as Record<string, string>,
  };
  return {
    term: termData(input, previous.recordsTime),
    planned: appointment.terms[0] as unknown as EmploymentTerm,
  };
}

/** Approver routing reads stored roles, so changed ones are written before any term is routed. */
async function writeRoles(
  tx: HrImportTransaction,
  updates: PersonUpdate[],
  roleOf: (update: PersonUpdate) => Role,
) {
  const changed = updates.filter(({ person, identity }) => identity.role !== person.role);
  for (const role of new Set(changed.map(roleOf))) {
    const ids = changed.filter((update) => roleOf(update) === role).map(({ person }) => person.id);
    await forEachHrImportBatch(ids, async (batch) => {
      await tx.person.updateMany({ where: { id: { in: [...batch] } }, data: { role } });
    });
  }
}

/**
 * Writes end dates and new terms through the rules of the people module. A person it refuses is
 * reported and left unchanged; everyone else continues.
 */
async function changeAppointments(
  tx: HrImportTransaction,
  dependencies: HrImportDependencies,
  plan: HrImportPlan,
  records: Records,
  personIds: (externalId: string) => string | undefined,
) {
  const issues: HrImportIssue[] = [];
  const refused = new Set<PersonUpdate>();
  const prepared = new Map<
    PersonUpdate,
    ReturnType<typeof termFor> & {
      routing: Awaited<ReturnType<HrImportDependencies['employment']['prepareTerm']>>;
    }
  >();
  const routed = plan.updates.filter((entry) => entry.termChange);
  if (routed.length) await writeRoles(tx, plan.updates, ({ identity }) => identity.role);
  // Closing checks and routing for everyone, because their locks come before the person locks.
  for (const update of routed) {
    try {
      const next = termFor(update, records, personIds);
      const routing = await dependencies.employment.prepareTerm(
        tx,
        ACTOR_ID,
        update.person.id,
        next.planned,
        next.term,
      );
      prepared.set(update, { ...next, routing });
    } catch (error) {
      refused.add(update);
      issues.push(refusal(update.row.externalId, error));
    }
  }

  await lockPersonWritesWaiting(tx, [
    ...plan.updates.filter((update) => !refused.has(update)).map((update) => update.person.id),
    ...plan.adopted,
  ]);

  const termsAppended: string[] = [];
  const reviewRequired: string[] = [];
  for (const update of plan.updates) {
    if (refused.has(update) || (!update.termChange && !update.endDate)) continue;
    await tx.$executeRaw`SAVEPOINT hr_import_person`;
    try {
      if (update.endDate) {
        await dependencies.employment.endAppointment(
          tx,
          ACTOR_ID,
          update.endDate.assignmentId,
          update.endDate.date,
          CHANGE_REASON,
        );
      }
      const next = prepared.get(update);
      if (next) {
        const { review } = await dependencies.employment.writeTerm(
          tx,
          ACTOR_ID,
          known(update.termChange).assignmentId,
          next.planned,
          next.term,
          next.routing,
        );
        termsAppended.push(update.row.externalId);
        if (review.length) reviewRequired.push(update.row.externalId);
      }
      await tx.$executeRaw`RELEASE SAVEPOINT hr_import_person`;
    } catch (error) {
      const issue = refusal(update.row.externalId, error);
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT hr_import_person`;
      refused.add(update);
      issues.push(issue);
    }
  }

  // A refused row changes nothing, its role included.
  await writeRoles(tx, [...refused], ({ person }) => person.role);

  return {
    applied: plan.updates.filter((update) => !refused.has(update)),
    terms: prepared,
    issues,
    termsAppended,
    reviewRequired,
  };
}

/** One entry per person whose stored values change, with only the values that did. */
function auditEntries(
  plan: HrImportPlan,
  createdIds: Map<string, string>,
  records: Records,
  changes: Awaited<ReturnType<typeof changeAppointments>>,
  personIds: (externalId: string) => string | undefined,
) {
  const entry = (action: string, personId: string, before: object, after: object) => ({
    actorId: ACTOR_ID,
    action,
    entityType: 'Person',
    entityId: personId,
    before: before as Prisma.JsonObject,
    after: after as Prisma.JsonObject,
    reason: CHANGE_REASON,
  });
  const created = plan.creates.map((create) =>
    entry(
      'HR_MASTER_PERSON_CREATED',
      known(createdIds.get(create.row.externalId)),
      {},
      {
        externalId: create.row.externalId,
        email: create.row.email,
        role: create.role,
        organizationUnitId: known(records.unitIds.get(create.unit)),
        workTimeModelId: known(records.modelIds.get(create.model)),
        supervisorId: (create.supervisor && personIds(create.supervisor)) || null,
      },
    ),
  );
  const updated = changes.applied.map((update) => {
    const { person, identity, record, endDate } = update;
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    const note = (field: string, from: unknown, to: unknown) => {
      if (to === undefined || from === to) return;
      before[field] = from;
      after[field] = to;
    };
    for (const field of ['externalId', 'firstName', 'lastName', 'email', 'role'] as const) {
      note(field, person[field], identity[field]);
    }
    if (record.unit !== undefined) {
      note('organizationUnitId', person.organizationUnitId, records.unitIds.get(record.unit));
    }
    if (record.model !== undefined) {
      note('workTimeModelId', person.workTimeModelId, records.modelIds.get(record.model));
    }
    if (record.supervisor !== undefined) {
      const next = record.supervisor === null ? null : personIds(record.supervisor);
      note('supervisorId', person.supervisorId, next);
    }
    const end = endDate?.date ?? record.endDate;
    note('employmentEndDate', null, end?.toISOString());
    const next = changes.terms.get(update);
    if (next) {
      const { previous } = known(update.termChange);
      for (const field of ['organizationUnitId', 'supervisorId', 'workTimeModelId'] as const) {
        note(field, previous[field], next.term[field]);
      }
      for (const field of ['weeklyHours', 'dailyTargetHours'] as const) {
        const from = previous[field] === null ? null : Number(previous[field]);
        note(field, from, next.term[field]);
      }
      after.effectiveFrom = next.term.effectiveFrom.toISOString();
    }
    return entry('HR_MASTER_PERSON_UPDATED', person.id, before, after);
  });
  return [...created, ...updated];
}

async function missingFromFeed(tx: HrImportTransaction, feed: ReadonlySet<string>) {
  const staff = await tx.person.findMany({
    where: { AND: [{ externalId: { not: null } }, currentStaffWhere()] },
    select: { externalId: true },
    orderBy: { externalId: 'asc' },
  });
  const missing = staff.flatMap(({ externalId }) =>
    externalId && !feed.has(externalId) ? [externalId] : [],
  );
  return { count: missing.length, externalIds: missing.slice(0, LISTED_MISSING_PEOPLE) };
}

export async function reconcileHrImportRows(
  tx: HrImportTransaction,
  dependencies: HrImportDependencies,
  rows: ValidatedHrImportRow[],
  /** Every staff number in the source, including those of rows that failed validation. */
  feed: ReadonlySet<string>,
) {
  await lockEmploymentPopulationWrites(tx);
  const snapshot = await loadSnapshot(tx, rows);
  const plan = planHrImport(snapshot, rows);
  const records = await writeRecords(tx, snapshot, plan);
  const createdIds = await createPeople(tx, plan, records);
  const storedIds = new Map(
    snapshot.people.flatMap((person) =>
      person.externalId ? [[person.externalId, person.id] as const] : [],
    ),
  );
  // A person matched by email gets the staff number of the row only now.
  for (const update of plan.updates) storedIds.set(update.identity.externalId, update.person.id);
  const personIds = (externalId: string) => createdIds.get(externalId) ?? storedIds.get(externalId);

  const changes = await changeAppointments(tx, dependencies, plan, records, personIds);
  await updatePeople(tx, changes.applied, records);
  await linkSupervisors(tx, [
    ...plan.creates.flatMap(({ row, supervisor }) =>
      supervisor
        ? [
            {
              personId: known(createdIds.get(row.externalId)),
              supervisorId: known(personIds(supervisor)),
            },
          ]
        : [],
    ),
    ...changes.applied.flatMap(({ person, record }) =>
      record.supervisor === undefined
        ? []
        : [
            {
              personId: person.id,
              supervisorId: record.supervisor === null ? null : known(personIds(record.supervisor)),
            },
          ],
    ),
  ]);
  await reconcileLegacyEmployment(tx, [...createdIds.values(), ...plan.adopted]);
  const adopted = new Set(plan.adopted);
  await writeStatedHours(tx, [
    ...plan.creates.map(({ row }) => ({ personId: known(createdIds.get(row.externalId)), row })),
    ...changes.applied
      .filter(({ person }) => adopted.has(person.id))
      .map(({ person, row }) => ({ personId: person.id, row })),
  ]);
  await dependencies.auditHelper.appendAuditMany(
    auditEntries(plan, createdIds, records, changes, personIds),
    tx,
  );

  const skipped = new Set([
    ...plan.skipped,
    ...plan.updates
      .filter((update) => !changes.applied.includes(update))
      .map((update) => update.row.externalId),
  ]);
  const roles = new Map<string, Role>(
    snapshot.people.flatMap((person) =>
      person.externalId ? [[person.externalId, person.role] as const] : [],
    ),
  );
  for (const create of plan.creates) roles.set(create.row.externalId, create.role);
  for (const update of changes.applied) roles.set(update.row.externalId, update.identity.role);
  const supervisors = new Set(
    rows.flatMap((row) =>
      !skipped.has(row.externalId) && row.supervisorExternalId ? [row.supervisorExternalId] : [],
    ),
  );

  return {
    createdRows: plan.creates.length,
    updatedRows: changes.applied.length,
    unchangedRows: rows.length - skipped.size - plan.creates.length - changes.applied.length,
    skippedRows: skipped.size,
    issues: [...plan.issues, ...changes.issues],
    termsAppended: changes.termsAppended,
    reviewRequired: changes.reviewRequired,
    missingFromFeed: await missingFromFeed(tx, feed),
    supervisorsWithoutApprovalRole: [...supervisors]
      .filter((externalId) => {
        const role = roles.get(externalId);
        return role !== undefined && !LEAVE_APPROVER_ROLES.has(role);
      })
      .sort(),
  };
}

function runStatus(summary: HrImportRunSummary): 'SUCCEEDED' | 'PARTIAL' | 'FAILED' {
  if (summary.errorCount === 0) return 'SUCCEEDED';
  const imported = summary.createdRows + summary.updatedRows + summary.unchangedRows;
  return imported > 0 ? 'PARTIAL' : 'FAILED';
}

export async function finalizeHrImportRun(
  auditHelper: Pick<AuditHelper, 'appendAudit'>,
  summary: HrImportRunSummary,
  db: HrImportTransaction,
) {
  const run = await db.hrImportRun.create({
    data: {
      source: summary.source,
      sourceFile: summary.sourceFile ?? undefined,
      status: runStatus(summary),
      totalRows: summary.totalRows,
      createdRows: summary.createdRows,
      updatedRows: summary.updatedRows,
      skippedRows: summary.skippedRows,
      errorCount: summary.errorCount,
      summary: summary as Prisma.InputJsonValue,
      importedById: ACTOR_ID,
    },
  });

  await auditHelper.appendAudit(
    {
      actorId: ACTOR_ID,
      action: 'HR_MASTER_IMPORT_COMPLETED',
      entityType: 'HrImportRun',
      entityId: run.id,
      after: summary,
      reason: summary.source,
    },
    db,
  );

  return {
    id: run.id,
    source: run.source,
    sourceFile: run.sourceFile,
    status: run.status,
    totalRows: run.totalRows,
    createdRows: run.createdRows,
    updatedRows: run.updatedRows,
    skippedRows: run.skippedRows,
    errorCount: run.errorCount,
    summary: run.summary,
    importedAt: run.importedAt.toISOString(),
  };
}
