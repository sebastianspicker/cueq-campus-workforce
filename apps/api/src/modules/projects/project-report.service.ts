import { projectSummaryCsv, type ProjectEffortSummary } from './project-report-csv.js';
/** Privacy-thresholded project effort summaries and CSV rendering. */
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ProjectReportQuerySchema } from '@cueq/contracts';
import { Prisma } from '@cueq/database';
import { rangeIsSuppressed } from '../../application/reporting/monthly-privacy.js';
import { reportingPrivacyThreshold } from '../../application/reporting/privacy-threshold.js';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { decimalNumber } from './project-dto.js';
import { assertProjectScope } from './project-scope.js';

type ProjectMonth = {
  month: string;
  everyone: number;
  others: number;
  minutes: number | bigint;
};

/** `bookings.startTime` is stored in UTC without a zone. */
const BERLIN_MONTH = Prisma.sql`to_char(b."startTime" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin', 'YYYY-MM')`;

function hours(months: ProjectMonth[]) {
  const minutes = months.reduce((sum, month) => sum + Number(month.minutes), 0);
  return Number((minutes / 60).toFixed(2));
}

@Injectable()
export class ProjectReportService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  async summary(actorId: string, projectId: string, query: unknown, format = 'json') {
    const input = parseRequest(ProjectReportQuerySchema, query);
    const from = input.from.slice(0, 7);
    const to = input.to.slice(0, 7);
    return this.prisma.$transaction(async (tx): Promise<ProjectEffortSummary> => {
      await assertProjectScope(tx, actorId, 'projects.read', projectId);
      const project = await tx.project.findUnique({ where: { id: projectId } });
      if (!project) throw new NotFoundException('Project not found.');
      const allMonths = await tx.$queryRaw<ProjectMonth[]>(Prisma.sql`
        SELECT ${BERLIN_MONTH} AS month,
          COUNT(DISTINCT a."personId")::integer AS everyone,
          (COUNT(DISTINCT a."personId") FILTER (WHERE a."personId" <> ${actorId}))::integer AS others,
          SUM(a.minutes)::bigint AS minutes
        FROM project_time_allocations a
        JOIN bookings b ON b.id = a."bookingId"
        WHERE a."projectId" = ${projectId} AND a.minutes > 0
        GROUP BY 1
      `);
      const months = allMonths.filter(({ month }) => month >= from && month <= to);
      const minGroupSize = reportingPrivacyThreshold();
      const suppressed = rangeIsSuppressed(months, minGroupSize);
      let population: number | null = null;
      let totals: ProjectEffortSummary['totals'] = null;
      if (!suppressed) {
        const [people] = await tx.$queryRaw<Array<{ count: number }>>(Prisma.sql`
          SELECT COUNT(DISTINCT a."personId")::integer AS count
          FROM project_time_allocations a
          JOIN bookings b ON b.id = a."bookingId"
          WHERE a."projectId" = ${projectId} AND a.minutes > 0
            AND ${BERLIN_MONTH} BETWEEN ${from} AND ${to}
        `);
        population = people?.count ?? 0;
        const budgetHours = decimalNumber(project.budgetHours);
        // The hours of the whole project minus the shown months would expose a hidden month.
        const totalRecordedHours = rangeIsSuppressed(allMonths, minGroupSize)
          ? null
          : hours(allMonths);
        totals = {
          budgetHours,
          recordedHours: hours(months),
          totalRecordedHours,
          varianceHours:
            budgetHours === null || totalRecordedHours === null
              ? null
              : Number((budgetHours - totalRecordedHours).toFixed(2)),
        };
      }
      await this.audit.appendAudit(
        {
          actorId,
          action: 'REPORT_ACCESSED',
          entityType: 'ProjectReport',
          entityId: `${projectId}:${input.from}:${input.to}`,
          after: {
            report: 'project-effort',
            projectId,
            format,
            suppressed,
          },
        },
        tx,
      );
      return {
        projectId: project.id,
        code: project.code,
        name: project.name,
        parentId: project.parentId,
        from: input.from,
        to: input.to,
        suppression: { suppressed, minGroupSize, population },
        totals,
      };
    });
  }

  async csv(actorId: string, projectId: string, query: unknown) {
    const summary = await this.summary(actorId, projectId, query, 'csv');
    const safeCode = summary.code.replaceAll(/[^A-Za-z0-9._-]/gu, '_').slice(0, 100);
    return {
      csv: projectSummaryCsv(summary),
      filename: `project-effort-${safeCode}-${summary.from.slice(0, 10)}-${summary.to.slice(0, 10)}.csv`,
    };
  }
}
