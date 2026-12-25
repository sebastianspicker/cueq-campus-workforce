/** Executes role-scoped reporting queries with the provider's existing collaborators. */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Role, type ClosingStatus } from '@cueq/database';
import {
  ClosingCompletionQuerySchema,
  OeOvertimeQuerySchema,
  TeamAbsenceQuerySchema,
} from '@cueq/contracts';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import type { AuditHelper } from '../audit/public.js';
import {
  closingCompletionTotalsFromGroups,
  databaseNumber,
  overtimeTotalsFromAggregate,
} from './reporting-analytics-aggregation.helper.js';
import { HR_LIKE_ROLES, TIME_TRACKED_ROLES, type PersonHelper } from '../people/public.js';
import {
  calendarMonths,
  peopleInMonth,
  summarizeAbsences,
  type TermAbsence,
  type UnitMember,
} from './absence-report-months.js';
import type { ReportingComplianceHelper } from './reporting-compliance.helper.js';

type ReportingAnalyticsCollaborators = {
  prisma: PrismaService;
  auditHelper: AuditHelper;
  personHelper: PersonHelper;
  complianceHelper: ReportingComplianceHelper;
};

export async function reportTeamAbsence(
  { prisma, auditHelper, personHelper, complianceHelper }: ReportingAnalyticsCollaborators,
  user: AuthenticatedIdentity,
  query: unknown,
) {
  const actor = await personHelper.personForUser(user);
  const parsed = parseRequest(TeamAbsenceQuerySchema, query);
  const targetOuId = parsed.organizationUnitId ?? actor.organizationUnitId;

  if (user.role === Role.TEAM_LEAD && targetOuId !== actor.organizationUnitId) {
    throw new ForbiddenException('Team leads can only access reports for their own unit.');
  }

  const from = new Date(`${parsed.from}T00:00:00.000Z`);
  const to = new Date(`${parsed.to}T23:59:59.000Z`);
  const members = await prisma.$queryRaw<UnitMember[]>`
    SELECT assignment."personId" AS "personId",
           assignment."employmentStartDate" AS "employmentStartDate",
           assignment."employmentEndDate" AS "employmentEndDate",
           term."effectiveFrom" AS "effectiveFrom",
           term."effectiveTo" AS "effectiveTo"
    FROM "employment_assignments" AS assignment
    INNER JOIN "persons" AS person ON person."id" = assignment."personId"
    INNER JOIN "employment_terms" AS term ON term."assignmentId" = assignment."id"
    WHERE person."role"::text = ANY(${TIME_TRACKED_ROLES})
      AND term."organizationUnitId" = ${targetOuId}
      AND (assignment."employmentStartDate" IS NULL OR assignment."employmentStartDate" <= ${to})
      AND (assignment."employmentEndDate" IS NULL OR assignment."employmentEndDate" >= ${from})
      AND (term."effectiveFrom" IS NULL OR term."effectiveFrom" <= ${to})
      AND (term."effectiveTo" IS NULL OR term."effectiveTo" > ${from})
  `;
  const months = calendarMonths(parsed.from, parsed.to);
  const monthlyPeople = months.map((month) => peopleInMonth(members, month));
  const minGroupSize = complianceHelper.minGroupSize();
  const canViewAbsenceTypeBuckets = HR_LIKE_ROLES.has(user.role);
  let summary: ReturnType<typeof summarizeAbsences> = null;

  if (monthlyPeople.every((people) => people.size >= minGroupSize)) {
    const absences = await prisma.$queryRaw<TermAbsence[]>`
      SELECT absence."personId" AS "personId",
             absence."type"::text AS "type",
             absence."startDate" AS "startDate",
             absence."endDate" AS "endDate",
             absence."days" AS "days",
             term."workingDays" AS "workingDays",
             calendar."holidayDates" AS "holidayDates",
             calendar."region" AS "region"
      FROM "absences" AS absence
      INNER JOIN "persons" AS person
        ON person."id" = absence."personId"
        AND person."role"::text = ANY(${TIME_TRACKED_ROLES})
      INNER JOIN "employment_terms" AS term
        ON term."assignmentId" = absence."assignmentId"
        AND term."organizationUnitId" = ${targetOuId}
        AND (term."effectiveFrom" IS NULL OR term."effectiveFrom" <= absence."startDate")
        AND (term."effectiveTo" IS NULL OR term."effectiveTo" > absence."startDate")
      INNER JOIN "holiday_calendars" AS calendar ON calendar."id" = term."holidayCalendarId"
      WHERE absence."status"::text = 'APPROVED'
        AND absence."startDate" <= ${to}
        AND absence."endDate" >= ${from}
        AND NOT EXISTS (
          SELECT 1
          FROM "employment_terms" AS other_term
          WHERE other_term."assignmentId" = absence."assignmentId"
            AND other_term."organizationUnitId" <> ${targetOuId}
            AND (other_term."effectiveFrom" IS NULL OR other_term."effectiveFrom" < absence."endDate" + INTERVAL '1 day')
            AND (other_term."effectiveTo" IS NULL OR other_term."effectiveTo" > absence."startDate")
        )
    `;
    summary = summarizeAbsences(absences, months, actor.id, minGroupSize);
  }
  const suppressed = summary === null;

  await auditHelper.appendAudit({
    actorId: actor.id,
    action: 'REPORT_ACCESSED',
    entityType: 'Report',
    entityId: `team-absence:${targetOuId}:${parsed.from}:${parsed.to}`,
    after: {
      report: 'team-absence',
      organizationUnitId: targetOuId,
      suppressed,
      absenceTypeBucketsVisible: canViewAbsenceTypeBuckets && !suppressed,
    },
  });

  return {
    organizationUnitId: targetOuId,
    from: parsed.from,
    to: parsed.to,
    suppression: {
      suppressed,
      minGroupSize,
      population: suppressed ? null : new Set(monthlyPeople.flatMap((people) => [...people])).size,
    },
    totals: summary?.totals ?? null,
    buckets: canViewAbsenceTypeBuckets ? (summary?.buckets ?? []) : [],
  };
}

export async function reportOeOvertime(
  { prisma, auditHelper, personHelper, complianceHelper }: ReportingAnalyticsCollaborators,
  user: AuthenticatedIdentity,
  query: unknown,
) {
  const actor = await personHelper.personForUser(user);
  const parsed = parseRequest(OeOvertimeQuerySchema, query);
  const targetOuId = parsed.organizationUnitId ?? actor.organizationUnitId;

  if (user.role === Role.TEAM_LEAD && targetOuId !== actor.organizationUnitId) {
    throw new ForbiddenException('Team leads can only access reports for their own unit.');
  }

  const from = new Date(`${parsed.from}T00:00:00.000Z`);
  const to = new Date(`${parsed.to}T23:59:59.000Z`);
  const minGroupSize = complianceHelper.minGroupSize();
  const [aggregate] = await prisma.$queryRaw<
    Array<{
      people: number | bigint;
      totalBalanceHours: unknown;
      totalOvertimeHours: unknown;
      invalidAccounts: number | bigint;
    }>
  >`
    WITH candidate_accounts AS (
      SELECT account.*,
             EXISTS (
               SELECT 1
               FROM "employment_terms" AS term
               WHERE term."assignmentId" = account."assignmentId"
                 AND term."organizationUnitId" = ${targetOuId}
                 AND (term."effectiveFrom" IS NULL OR term."effectiveFrom" <= account."periodStart")
                 AND (term."effectiveTo" IS NULL OR term."effectiveTo" >= account."periodEnd")
             ) AS eligible
      FROM "time_accounts" AS account
      WHERE account."periodStart" <= ${to}
        AND account."periodEnd" > ${from}
        AND EXISTS (
          SELECT 1
          FROM "employment_terms" AS term
          WHERE term."assignmentId" = account."assignmentId"
            AND term."organizationUnitId" = ${targetOuId}
            AND (term."effectiveFrom" IS NULL OR term."effectiveFrom" < account."periodEnd")
            AND (term."effectiveTo" IS NULL OR term."effectiveTo" > account."periodStart")
        )
    )
    SELECT COUNT(DISTINCT "personId") FILTER (WHERE eligible)::integer AS "people",
           COALESCE(SUM("balance") FILTER (WHERE eligible), 0)::numeric AS "totalBalanceHours",
           COALESCE(SUM("overtimeHours") FILTER (WHERE eligible), 0)::numeric AS "totalOvertimeHours",
           COUNT(*) FILTER (WHERE NOT eligible)::integer AS "invalidAccounts"
    FROM candidate_accounts
  `;
  if (databaseNumber(aggregate?.invalidAccounts) > 0) {
    throw new ConflictException({
      code: 'TIME_ACCOUNT_RECONCILIATION_REQUIRED',
      message:
        'An appointment account crosses an effective-term boundary; split or reconcile it before reporting.',
    });
  }
  const population = databaseNumber(aggregate?.people);
  const suppressed = population < minGroupSize;
  const totals = overtimeTotalsFromAggregate(
    {
      totalBalanceHours: aggregate?.totalBalanceHours ?? 0,
      totalOvertimeHours: aggregate?.totalOvertimeHours ?? 0,
    },
    population,
    suppressed,
  );

  await auditHelper.appendAudit({
    actorId: actor.id,
    action: 'REPORT_ACCESSED',
    entityType: 'Report',
    entityId: `oe-overtime:${targetOuId}:${parsed.from}:${parsed.to}`,
    after: {
      report: 'oe-overtime',
      organizationUnitId: targetOuId,
      suppressed,
    },
  });

  return {
    organizationUnitId: targetOuId,
    from: parsed.from,
    to: parsed.to,
    suppression: { suppressed, minGroupSize, population: suppressed ? null : population },
    totals,
  };
}

export async function reportClosingCompletion(
  { prisma, auditHelper, personHelper }: ReportingAnalyticsCollaborators,
  user: AuthenticatedIdentity,
  query: unknown,
) {
  const actor = await personHelper.personForUser(user);
  const parsed = parseRequest(ClosingCompletionQuerySchema, query);
  const from = new Date(`${parsed.from}T00:00:00.000Z`);
  const to = new Date(`${parsed.to}T23:59:59.000Z`);
  if (
    user.role === Role.TEAM_LEAD &&
    parsed.organizationUnitId &&
    parsed.organizationUnitId !== actor.organizationUnitId
  ) {
    throw new ForbiddenException('Team leads can only access reports for their own unit.');
  }
  const organizationUnitId =
    user.role === Role.TEAM_LEAD ? actor.organizationUnitId : (parsed.organizationUnitId ?? null);

  // A lead without a current appointment has an empty unit, which must not mean all units.
  const periods =
    organizationUnitId !== null
      ? await prisma.$queryRaw<Array<{ status: ClosingStatus; count: number | bigint }>>`
        SELECT period."status"::text AS "status", COUNT(*)::integer AS "count"
        FROM "closing_periods" AS period
        WHERE period."organizationUnitId" = ${organizationUnitId}
          AND period."periodStart" <= ${to}
          AND period."periodEnd" >= ${from}
        GROUP BY period."status"
        ORDER BY period."status" ASC
      `
      : await prisma.$queryRaw<Array<{ status: ClosingStatus; count: number | bigint }>>`
        SELECT period."status"::text AS "status", COUNT(*)::integer AS "count"
        FROM "closing_periods" AS period
        WHERE period."periodStart" <= ${to}
          AND period."periodEnd" >= ${from}
        GROUP BY period."status"
        ORDER BY period."status" ASC
      `;
  const totals = closingCompletionTotalsFromGroups(periods);

  await auditHelper.appendAudit({
    actorId: actor.id,
    action: 'REPORT_ACCESSED',
    entityType: 'Report',
    entityId: `closing-completion:${parsed.from}:${parsed.to}`,
    after: { report: 'closing-completion', organizationUnitId },
  });

  return { from: parsed.from, to: parsed.to, organizationUnitId, totals };
}
