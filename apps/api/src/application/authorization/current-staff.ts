/** Who still works here: roles and capability grants end with the last appointment. */
import { Prisma } from '@cueq/database';
import { DefaultCapabilitySchema } from '@cueq/contracts';

const berlinDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' });

/** Employment dates are inclusive calendar dates stored at UTC midnight. */
export function berlinToday(now: Date): Date {
  return new Date(`${berlinDay.format(now)}T00:00:00.000Z`);
}

/**
 * A moment as the zone-less UTC value the columns hold. Prisma binds a Date in raw SQL as
 * timestamptz, which PostgreSQL would otherwise convert with the session's time zone.
 */
export function utcSql(moment: Date): Prisma.Sql {
  return Prisma.sql`(${moment}::timestamptz AT TIME ZONE 'UTC')`;
}

/** Former staff keep these grants for themselves, so that they can still read their own file. */
const OWN_DATA_CAPABILITIES = ['personnel.read', 'documents.read'];

function runningOn(today: Date) {
  return [
    { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: today } }] },
    { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: today } }] },
  ];
}

/**
 * Somebody works here while one of their appointments is running, from its first to its last day.
 * The dates on the person record count only for people without any appointment.
 */
export function currentStaffWhere(now = new Date()): Prisma.PersonWhereInput {
  const running = runningOn(berlinToday(now));
  return {
    OR: [
      { employmentAssignments: { some: { AND: running } } },
      { employmentAssignments: { none: {} }, AND: running },
    ],
  };
}

/** Restricts capability grants to current staff, apart from reading one's own data. */
export function usableGrantWhere(now = new Date()): Prisma.CapabilityGrantWhereInput {
  return {
    OR: [
      { scope: 'SELF', capability: { in: OWN_DATA_CAPABILITIES } },
      { grantee: currentStaffWhere(now) },
    ],
  };
}

/** currentStaffWhere for raw queries: whether this person still works here. */
export function currentStaffSql(personId: Prisma.Sql, now: Date): Prisma.Sql {
  const today = utcSql(berlinToday(now));
  const running = (alias: Prisma.Sql) => Prisma.sql`(
      (${alias}."employmentStartDate" IS NULL OR ${alias}."employmentStartDate" <= ${today})
      AND (${alias}."employmentEndDate" IS NULL OR ${alias}."employmentEndDate" >= ${today}))`;
  return Prisma.sql`EXISTS (SELECT 1 FROM persons staff WHERE staff.id = ${personId} AND (
      EXISTS (SELECT 1 FROM employment_assignments own
        WHERE own."personId" = staff.id AND ${running(Prisma.sql`own`)})
      OR (${running(Prisma.sql`staff`)}
        AND NOT EXISTS (SELECT 1 FROM employment_assignments any_own WHERE any_own."personId" = staff.id))
    ))`;
}

/** The same rule for raw queries, which must bind capability_grants as g. */
export function usableGrantSql(now = new Date()): Prisma.Sql {
  return Prisma.sql`((g.scope = 'SELF' AND g.capability IN (${Prisma.join(OWN_DATA_CAPABILITIES)}))
    OR ${currentStaffSql(Prisma.sql`g."granteeId"`, now)})`;
}

/**
 * What raw queries select grants from, bound as g: the stored grants, plus a SELF grant for every
 * current staff member and every default right. The list in the contract bounds what a stored
 * default can give.
 */
export function grantsSql(now = new Date()): Prisma.Sql {
  return Prisma.sql`(
    SELECT id, "granteeId", capability, scope, "targetId", "activeFrom", "activeTo", "revokedAt"
    FROM capability_grants
    UNION ALL
    SELECT 'default:' || d.capability, holder.id, d.capability, 'SELF', NULL, d."createdAt", NULL, NULL
    FROM default_capabilities d CROSS JOIN persons holder
    WHERE d.capability IN (${Prisma.join(DefaultCapabilitySchema.options)})
      AND ${currentStaffSql(Prisma.sql`holder.id`, now)}
  ) g`;
}

/** Unrevoked, running at the given moment and usable, for raw queries that select from grantsSql. */
export function activeGrantSql(now = new Date()): Prisma.Sql {
  return Prisma.sql`g."revokedAt" IS NULL AND g."activeFrom" <= ${utcSql(now)}
    AND (g."activeTo" IS NULL OR g."activeTo" > ${utcSql(now)})
    AND ${usableGrantSql(now)}`;
}

/**
 * Terms in force today, by the same calendar day as effectiveUnitId: a term that starts during the
 * day counts from the next one. The enclosing query must bind employment_assignments as a and
 * employment_terms as t.
 */
export function currentTermSql(now: Date): Prisma.Sql {
  const today = utcSql(berlinToday(now));
  return Prisma.sql`(a."employmentStartDate" IS NULL OR a."employmentStartDate" <= ${today})
    AND (a."employmentEndDate" IS NULL OR a."employmentEndDate" >= ${today})
    AND (t."effectiveFrom" IS NULL OR t."effectiveFrom" <= ${today})
    AND (t."effectiveTo" IS NULL OR t."effectiveTo" > ${today})`;
}

/** The rule of currentTermSql for Prisma queries. */
export function currentTermWhere(now = new Date()): Prisma.EmploymentTermWhereInput {
  const today = berlinToday(now);
  return {
    assignment: { AND: runningOn(today) },
    AND: [
      { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: today } }] },
      { OR: [{ effectiveTo: null }, { effectiveTo: { gt: today } }] },
    ],
  };
}
