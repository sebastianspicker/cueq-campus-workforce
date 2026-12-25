/** Executes the locked, idempotent closing-export lifecycle inside one transaction. */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ClosingStatus, type Prisma } from '@cueq/database';
import { applyCutoffLock } from '@cueq/domain';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import type { AuditHelper, EventOutboxHelper } from '../audit/public.js';
import {
  buildClosingExportArtifact,
  closingExportResponse,
  type ClosingExportArtifact,
  type ExistingClosingExportRun,
} from './closing-export-artifact.js';
import { toCoreClosingStatus } from '../../platform/transactions/closing-lock.helper.js';
import {
  lockClosingPeriodWrites,
  lockEmploymentPopulationWrites,
} from '../../platform/transactions/transaction-lock.helper.js';
import { toClosingActorRole, toPersistenceClosingStatus } from './closing-mapping.js';
import type { ClosingAccount, TimeAccountsPort } from '../attendance/public.js';

type ClosingExportActor = {
  id: string;
  role: AuthenticatedIdentity['role'];
};

type ClosingExportLifecycleDependencies = {
  auditHelper: Pick<AuditHelper, 'appendAudit'>;
  eventOutboxHelper: Pick<EventOutboxHelper, 'enqueueDomainEvent'>;
  timeAccounts: Pick<TimeAccountsPort, 'assertCompleteForClosing'>;
};

export async function runClosingExportLifecycle(
  tx: Prisma.TransactionClient,
  closingPeriodId: string,
  format: string,
  actor: ClosingExportActor,
  dependencies: ClosingExportLifecycleDependencies,
) {
  await lockClosingPeriodWrites(tx, closingPeriodId);
  const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
  if (!period) throw new NotFoundException('Closing period not found.');
  await lockEmploymentPopulationWrites(tx);
  const matched = await dependencies.timeAccounts.assertCompleteForClosing(tx, period);
  const accounts = await withPersonnelNumbers(tx, matched);
  const exportArtifact = buildClosingExportArtifact(accounts, format, closingPeriodId);
  const latestRun = await tx.exportRun.findFirst({
    where: { closingPeriodId },
    orderBy: [{ exportedAt: 'desc' }, { id: 'desc' }],
  });
  const unchanged = hasSameNumbers(accounts, latestRun, closingPeriodId);
  const exported = period.status === ClosingStatus.EXPORTED;
  if (exported && latestRun && !unchanged) {
    throw new ConflictException({
      code: 'CLOSING_EXPORT_CHANGED',
      message:
        'The hours or personnel numbers have changed since this month was exported. Request a post-close correction to export a new file.',
    });
  }

  const existingRun = await findExistingExportRun(
    tx,
    closingPeriodId,
    format,
    exportArtifact.checksum,
  );
  if (existingRun && isCommittedExport(existingRun, period.status)) {
    // Every further hand-out of the payroll data leaves a trace.
    await auditRepeatedExport(dependencies.auditHelper, actor.id, existingRun, tx);
    return closingExportResponse(existingRun);
  }

  await transitionPeriodForExport(tx, period.status, closingPeriodId, actor.role);
  // Read before this run is stored: what it is going to replace.
  const replaces = await replacementOf(tx, closingPeriodId, latestRun);
  let exportRun = await persistExportRun(
    tx,
    existingRun,
    closingPeriodId,
    format,
    exportArtifact,
    actor.id,
  );
  if (existingRun && exported) {
    await auditArtifactBackfill(dependencies.auditHelper, actor.id, existingRun, exportRun, tx);
    return closingExportResponse(exportRun);
  }

  if (existingRun && !unchanged) {
    // Back to earlier numbers: that file is the valid one again.
    exportRun = await tx.exportRun.update({
      where: { id: existingRun.id },
      data: { exportedAt: new Date() },
    });
  }
  await auditExport(dependencies.auditHelper, actor.id, exportRun, tx);
  // Payroll is not told twice about numbers it already has.
  if (!(existingRun && unchanged)) {
    await publishExport(dependencies.eventOutboxHelper, closingPeriodId, exportRun, replaces, tx);
  }
  return closingExportResponse(exportRun);
}

/** Compared in that run's format, so that another format of the same numbers counts as the same. */
function hasSameNumbers(
  accounts: Awaited<ReturnType<typeof withPersonnelNumbers>>,
  run: ExistingClosingExportRun | null,
  closingPeriodId: string,
): boolean {
  return (
    run !== null &&
    buildClosingExportArtifact(accounts, run.format, closingPeriodId).checksum === run.checksum
  );
}

/** Every new file replaces what was exported for this period before. */
async function replacementOf(
  tx: Prisma.TransactionClient,
  closingPeriodId: string,
  latestRun: ExistingClosingExportRun | null,
) {
  if (!latestRun) return { revision: 1, supersedesExportRunId: null };
  const earlier = await tx.exportRun.count({ where: { closingPeriodId } });
  return { revision: earlier + 1, supersedesExportRunId: latestRun.id };
}

/** In the order the files have always had, so that the same numbers give the same checksum. */
async function withPersonnelNumbers(tx: Prisma.TransactionClient, accounts: ClosingAccount[]) {
  const people = await tx.person.findMany({
    where: { id: { in: [...new Set(accounts.map((account) => account.personId))] } },
    select: { id: true, externalId: true },
  });
  const numbers = new Map(people.map((person) => [person.id, person.externalId]));
  return accounts
    .map((account) => ({ ...account, externalId: numbers.get(account.personId) ?? null }))
    .sort(
      (left, right) =>
        left.personId.localeCompare(right.personId) ||
        left.assignmentId.localeCompare(right.assignmentId) ||
        left.periodStart.getTime() - right.periodStart.getTime(),
    );
}

function findExistingExportRun(
  tx: Prisma.TransactionClient,
  closingPeriodId: string,
  format: string,
  checksum: string,
) {
  return tx.exportRun.findUnique({
    where: { closingPeriodId_format_checksum: { closingPeriodId, format, checksum } },
  });
}

function isCommittedExport(run: ExistingClosingExportRun, status: ClosingStatus): boolean {
  return Boolean(run.artifact && run.contentType && status === ClosingStatus.EXPORTED);
}

async function transitionPeriodForExport(
  tx: Prisma.TransactionClient,
  currentStatus: ClosingStatus,
  closingPeriodId: string,
  actorRole: AuthenticatedIdentity['role'],
): Promise<void> {
  if (currentStatus === ClosingStatus.EXPORTED) return;

  const transition = applyCutoffLock({
    currentStatus: toCoreClosingStatus(currentStatus),
    action: 'EXPORT',
    actorRole: toClosingActorRole(actorRole),
    checklistHasErrors: false,
  });
  if (transition.violations.length > 0) {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: transition.violations.map((violation) => violation.message).join('; '),
      details: transition.violations,
    });
  }
  await tx.closingPeriod.update({
    where: { id: closingPeriodId },
    data: { status: toPersistenceClosingStatus(transition.nextStatus) },
  });
}

function persistExportRun(
  tx: Prisma.TransactionClient,
  existingRun: ExistingClosingExportRun | null,
  closingPeriodId: string,
  format: string,
  exportArtifact: ClosingExportArtifact,
  actorId: string,
) {
  if (!existingRun) {
    return tx.exportRun.create({
      data: {
        closingPeriodId,
        format,
        recordCount: exportArtifact.rows.length,
        checksum: exportArtifact.checksum,
        artifact: exportArtifact.artifact,
        contentType: exportArtifact.contentType,
        exportedById: actorId,
      },
    });
  }
  if (existingRun.artifact && existingRun.contentType) return existingRun;

  return tx.exportRun.update({
    where: { id: existingRun.id },
    data: {
      artifact: existingRun.artifact ?? exportArtifact.artifact,
      contentType: existingRun.contentType ?? exportArtifact.contentType,
    },
  });
}

async function auditArtifactBackfill(
  auditHelper: Pick<AuditHelper, 'appendAudit'>,
  actorId: string,
  existingRun: ExistingClosingExportRun,
  exportRun: ExistingClosingExportRun,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'EXPORT_ARTIFACT_BACKFILLED',
      entityType: 'ExportRun',
      entityId: exportRun.id,
      before: {
        artifactAvailable: Boolean(existingRun.artifact),
        contentType: existingRun.contentType,
      },
      after: {
        artifactAvailable: Boolean(exportRun.artifact),
        contentType: exportRun.contentType,
      },
    },
    tx,
  );
}

async function auditRepeatedExport(
  auditHelper: Pick<AuditHelper, 'appendAudit'>,
  actorId: string,
  exportRun: ExistingClosingExportRun,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'CLOSING_EXPORT_REPEATED',
      entityType: 'ExportRun',
      entityId: exportRun.id,
      after: { checksum: exportRun.checksum, format: exportRun.format },
    },
    tx,
  );
}

async function auditExport(
  auditHelper: Pick<AuditHelper, 'appendAudit'>,
  actorId: string,
  exportRun: ExistingClosingExportRun,
  tx: Prisma.TransactionClient,
): Promise<void> {
  await auditHelper.appendAudit(
    {
      actorId,
      action: 'CLOSING_EXPORTED',
      entityType: 'ExportRun',
      entityId: exportRun.id,
      after: {
        checksum: exportRun.checksum,
        recordCount: exportRun.recordCount,
        format: exportRun.format,
      },
    },
    tx,
  );
}

async function publishExport(
  eventOutboxHelper: Pick<EventOutboxHelper, 'enqueueDomainEvent'>,
  closingPeriodId: string,
  exportRun: ExistingClosingExportRun,
  replaces: { revision: number; supersedesExportRunId: string | null },
  tx: Prisma.TransactionClient,
): Promise<void> {
  await eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'export.ready',
      aggregateType: 'ExportRun',
      aggregateId: exportRun.id,
      payload: {
        closingPeriodId,
        format: exportRun.format,
        recordCount: exportRun.recordCount,
        checksum: exportRun.checksum,
        ...replaces,
      },
    },
    tx,
  );
}
