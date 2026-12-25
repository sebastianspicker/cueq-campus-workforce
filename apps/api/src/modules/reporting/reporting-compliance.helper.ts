import { nativeAuditVisibilitySql } from '../../application/audit/native-audit-visibility.js';
/** Supplies the group threshold and builds role-gated audit and compliance summaries. */
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { ClosingStatus } from '@cueq/database';
import { AuditSummaryQuerySchema, ComplianceSummaryQuerySchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { AuditHelper } from '../audit/public.js';
import { PersonHelper, SENSITIVE_REPORT_ALLOWED_ROLES } from '../people/public.js';
import {
  closingCompletionTotalsFromGroups,
  databaseNumber,
} from './reporting-analytics-aggregation.helper.js';

import { addDays, berlinMidnight } from '../../application/time/berlin-day.js';
import { reportingPrivacyThreshold } from '../../application/reporting/privacy-threshold.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';

/** From the first midnight to the one after the last day, as the audit page counts days. */
const berlinDays = ({ from, to }: { from: string; to: string }) => ({
  from: berlinMidnight(from),
  until: berlinMidnight(addDays(to, 1)),
});

/**
 * Provides the minimum-group threshold used by operational analytics and builds
 * sensitive audit/compliance summaries under explicit role checks.
 */
@Injectable()
export class ReportingComplianceHelper {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly auditHelper: AuditHelper,
    @Inject(PersonHelper) private readonly personHelper: PersonHelper,
  ) {}

  minGroupSize(): number {
    return reportingPrivacyThreshold();
  }

  private assertCanReadSensitiveReports(user: AuthenticatedIdentity) {
    if (!SENSITIVE_REPORT_ALLOWED_ROLES.has(user.role)) {
      throw new ForbiddenException('Role does not permit sensitive report access.');
    }
  }

  private async appendReportAccessAudit(
    actorId: string,
    report: 'audit-summary' | 'compliance-summary',
    from: string,
    to: string,
  ) {
    await this.auditHelper.appendAudit({
      actorId,
      action: 'REPORT_ACCESSED',
      entityType: 'Report',
      entityId: `${report}:${from}:${to}`,
      after: {
        report,
        suppressed: false,
      },
    });
  }

  async reportAuditSummary(user: AuthenticatedIdentity, query: unknown) {
    this.assertCanReadSensitiveReports(user);
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(AuditSummaryQuerySchema, query);
    const { from, until } = berlinDays(parsed);

    const [groups, [actors]] = await Promise.all([
      this.prisma.$queryRaw<Array<{ action: string; entityType: string; count: number | bigint }>>`
        SELECT "action", "entityType", COUNT(*)::integer AS "count"
        FROM "audit_entries"
        WHERE "timestamp" >= ${from} AND "timestamp" < ${until} AND ${nativeAuditVisibilitySql(actor.id)}
        GROUP BY "action", "entityType"
        ORDER BY "action" ASC, "entityType" ASC
      `,
      this.prisma.$queryRaw<Array<{ uniqueActors: number | bigint }>>`
        SELECT COUNT(DISTINCT "actorId")::integer AS "uniqueActors"
        FROM "audit_entries"
        WHERE "timestamp" >= ${from} AND "timestamp" < ${until} AND ${nativeAuditVisibilitySql(actor.id)}
      `,
    ]);

    const actionCounts = new Map<string, number>();
    const entityTypeCounts = new Map<string, number>();
    let entries = 0;
    for (const { action, entityType, count: rawCount } of groups) {
      const count = databaseNumber(rawCount);
      entries += count;
      actionCounts.set(action, (actionCounts.get(action) ?? 0) + count);
      entityTypeCounts.set(entityType, (entityTypeCounts.get(entityType) ?? 0) + count);
    }
    const byAction = [...actionCounts].map(([action, count]) => ({ action, count }));
    const byEntityType = [...entityTypeCounts]
      .map(([entityType, count]) => ({ entityType, count }))
      .sort((left, right) => left.entityType.localeCompare(right.entityType));

    const reportAccesses = actionCounts.get('REPORT_ACCESSED') ?? 0;
    const exportsTriggered = actionCounts.get('CLOSING_EXPORTED') ?? 0;
    const lockBlocks = actionCounts.get('CLOSING_LOCK_BLOCKED') ?? 0;

    await this.appendReportAccessAudit(actor.id, 'audit-summary', parsed.from, parsed.to);

    return {
      from: parsed.from,
      to: parsed.to,
      totals: {
        entries,
        uniqueActors: databaseNumber(actors?.uniqueActors),
        reportAccesses,
        exportsTriggered,
        lockBlocks,
      },
      byAction,
      byEntityType,
    };
  }

  async reportComplianceSummary(user: AuthenticatedIdentity, query: unknown) {
    this.assertCanReadSensitiveReports(user);
    const actor = await this.personHelper.personForUser(user);
    const parsed = parseRequest(ComplianceSummaryQuerySchema, query);
    const { from, until } = berlinDays(parsed);
    // The bounds of closing periods are stored in UTC.
    const firstDay = new Date(`${parsed.from}T00:00:00.000Z`);
    const lastDay = new Date(`${parsed.to}T23:59:59.999Z`);

    const [auditRows, periodGroups, exportRows, backupRows] = await Promise.all([
      this.prisma.$queryRaw<
        Array<{
          reportAccesses: number | bigint;
          suppressedReportAccesses: number | bigint;
          lockBlocks: number | bigint;
          postCloseCorrections: number | bigint;
        }>
      >`
        SELECT
          COUNT(*) FILTER (WHERE "action" = 'REPORT_ACCESSED')::integer AS "reportAccesses",
          COUNT(*) FILTER (
            WHERE "action" = 'REPORT_ACCESSED'
              AND "after" @> '{"suppressed": true}'::jsonb
          )::integer AS "suppressedReportAccesses",
          COUNT(*) FILTER (WHERE "action" = 'CLOSING_LOCK_BLOCKED')::integer AS "lockBlocks",
          COUNT(*) FILTER (
            WHERE "action" = 'POST_CLOSE_CORRECTION_APPLIED'
          )::integer AS "postCloseCorrections"
        FROM "audit_entries"
        WHERE "timestamp" >= ${from} AND "timestamp" < ${until} AND ${nativeAuditVisibilitySql(actor.id)}
      `,
      this.prisma.$queryRaw<Array<{ status: ClosingStatus; count: number | bigint }>>`
        SELECT "status"::text AS "status", COUNT(*)::integer AS "count"
        FROM "closing_periods"
        WHERE "periodStart" <= ${lastDay} AND "periodEnd" >= ${firstDay}
        GROUP BY "status"
        ORDER BY "status" ASC
      `,
      this.prisma.$queryRaw<
        Array<{
          runs: number | bigint;
          uniqueChecksums: number | bigint;
          lastRunAt: Date | null;
        }>
      >`
        SELECT COUNT(*)::integer AS "runs",
               COUNT(DISTINCT "checksum")::integer AS "uniqueChecksums",
               MAX("exportedAt") AS "lastRunAt"
        FROM "export_runs"
        WHERE "exportedAt" >= ${from} AND "exportedAt" < ${until}
      `,
      // The last verification counts even if it happened before the reported period.
      this.prisma.$queryRaw<Array<{ lastBackupRestoreVerifiedAt: Date | null }>>`
        SELECT MAX("timestamp") AS "lastBackupRestoreVerifiedAt"
        FROM "audit_entries"
        WHERE "action" = 'BACKUP_RESTORE_VERIFIED' AND "timestamp" < ${until}
          AND ${nativeAuditVisibilitySql(actor.id)}
      `,
    ]);

    const audit = auditRows[0];
    const reportAccesses = databaseNumber(audit?.reportAccesses);
    const suppressedReportAccesses = databaseNumber(audit?.suppressedReportAccesses);
    const suppressionRate =
      reportAccesses === 0 ? 0 : Number((suppressedReportAccesses / reportAccesses).toFixed(4));

    const closingTotals = closingCompletionTotalsFromGroups(periodGroups);
    const runs = databaseNumber(exportRows[0]?.runs);
    const uniqueChecksums = databaseNumber(exportRows[0]?.uniqueChecksums);
    const duplicateChecksums = runs - uniqueChecksums;

    await this.appendReportAccessAudit(actor.id, 'compliance-summary', parsed.from, parsed.to);

    return {
      from: parsed.from,
      to: parsed.to,
      privacy: {
        minGroupSize: this.minGroupSize(),
        reportAccesses,
        suppressedReportAccesses,
        suppressionRate,
      },
      closing: {
        periods: closingTotals.periods,
        exported: closingTotals.exported,
        completionRate: closingTotals.completionRate,
        lockBlocks: databaseNumber(audit?.lockBlocks),
        postCloseCorrections: databaseNumber(audit?.postCloseCorrections),
      },
      payrollExport: {
        runs,
        uniqueChecksums,
        duplicateChecksums,
        lastRunAt: exportRows[0]?.lastRunAt?.toISOString() ?? null,
      },
      operations: {
        lastBackupRestoreVerifiedAt:
          backupRows[0]?.lastBackupRestoreVerifiedAt?.toISOString() ?? null,
      },
    };
  }
}
