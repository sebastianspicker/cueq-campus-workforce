/** Adds names, numbered export runs and open correction requests to closing periods. */
import { WorkflowType } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { allowManualReviewStart } from './closing-config.js';
import { mapClosingPeriodResponse } from './closing-mapping.js';

export const closingExportMetadataSelect = {
  id: true,
  format: true,
  recordCount: true,
  checksum: true,
  exportedAt: true,
} as const;

export const closingPeriodViewInclude = {
  exportRuns: { select: closingExportMetadataSelect },
  organizationUnit: { select: { name: true } },
} as const;

type Period = Parameters<typeof mapClosingPeriodResponse>[0] & {
  organizationUnit: { name: string } | null;
};

/**
 * Numbers the runs in the order payroll got them, newest first. The latest one is valid, and so is
 * one per further format written since the latest approval: within a round the numbers are locked.
 */
export function describeExportRuns(
  runs: Array<{
    id: string;
    format: string;
    recordCount: number;
    checksum: string;
    exportedAt: Date;
  }>,
  closedAt: Date | null,
) {
  const ordered = [...runs].sort(
    (left, right) =>
      left.exportedAt.getTime() - right.exportedAt.getTime() || left.id.localeCompare(right.id),
  );
  const current = new Map<string, string>();
  for (const run of ordered) {
    if (run === ordered.at(-1) || (closedAt && run.exportedAt > closedAt)) {
      current.set(run.format, run.id);
    }
  }
  return ordered
    .map((run, index) => ({
      id: run.id,
      format: run.format,
      recordCount: run.recordCount,
      checksum: run.checksum,
      exportedAt: run.exportedAt.toISOString(),
      revision: index + 1,
      isCurrent: current.get(run.format) === run.id,
    }))
    .reverse();
}

/** One statement for the requests and one for the names, however many periods there are. */
export async function describeClosingPeriods(
  db: Pick<PrismaService, 'workflowInstance' | 'person'>,
  periods: Period[],
) {
  const requests = await db.workflowInstance.findMany({
    where: {
      type: WorkflowType.POST_CLOSE_CORRECTION,
      entityType: 'ClosingPeriod',
      entityId: { in: periods.map((period) => period.id) },
    },
    select: {
      id: true,
      entityId: true,
      status: true,
      reason: true,
      requesterId: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const personIds = new Set([
    ...requests.map((request) => request.requesterId),
    ...periods.flatMap((period) => [period.leadApprovedById, period.hrApprovedById]),
  ]);
  personIds.delete(null);
  const people = await db.person.findMany({
    where: { id: { in: [...personIds] as string[] } },
    select: { id: true, firstName: true, lastName: true },
  });
  const names = new Map(
    people.map((person) => [person.id, `${person.firstName} ${person.lastName}`]),
  );
  const nameOf = (personId: string | null) => (personId && names.get(personId)) || null;

  return periods.map((period) => ({
    ...mapClosingPeriodResponse(period),
    organizationUnitName: period.organizationUnit?.name ?? null,
    earlyStartAllowed: allowManualReviewStart(),
    leadApprovedByName: nameOf(period.leadApprovedById),
    hrApprovedByName: nameOf(period.hrApprovedById),
    exportRuns: describeExportRuns(period.exportRuns, period.closedAt),
    // As `assertCurrentCorrectionRound`: what was asked before the latest approval is finished.
    corrections: requests
      .filter(
        (request) =>
          request.entityId === period.id &&
          (!period.closedAt || request.createdAt > period.closedAt),
      )
      .map(({ id, status, reason, requesterId, createdAt }) => ({
        id,
        status,
        reason,
        requesterId,
        requesterName: nameOf(requesterId) ?? '',
        createdAt: createdAt.toISOString(),
      })),
  }));
}
