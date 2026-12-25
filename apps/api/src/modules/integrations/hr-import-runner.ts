import { BadRequestException, ConflictException } from '@nestjs/common';
import { z } from 'zod';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { assertIntegrationToken } from './credentials/integration-token.js';
import type { AuditHelper } from '../audit/public.js';
import type { HrMasterProviderPort } from './hr-master-provider.port.js';
import {
  finalizeHrImportRun,
  reconcileHrImportRows,
  type HrImportDependencies,
  type HrImportRunSummary,
} from './hr-import-reconciliation.helper.js';
import {
  parseHrImportCsv,
  validateHrImportRows,
  type ParsedHrImportRow,
  type ValidatedHrImportRow,
} from './hr-import-validation.js';

const MAX_HR_IMPORT_CSV_BYTES = 2_000_000;
const HR_IMPORT_ADVISORY_LOCK_NAMESPACE = 1_138_425_457;
export const HrImportPayloadSchema = z.object({
  source: z.enum(['FILE', 'API']).default('FILE'),
  sourceFile: z.string().optional(),
  csv: z.string().max(MAX_HR_IMPORT_CSV_BYTES).optional(),
});

type HrImportRunDependencies = Omit<HrImportDependencies, 'auditHelper'> & {
  prisma: PrismaService;
  provider: HrMasterProviderPort;
  auditHelper: AuditHelper;
};

async function importRowsInTransaction(
  dependencies: HrImportRunDependencies,
  validatedRows: ValidatedHrImportRow[],
  feed: ReadonlySet<string>,
  baseSummary: HrImportRunSummary,
) {
  return dependencies.prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(${HR_IMPORT_ADVISORY_LOCK_NAMESPACE}) AS acquired
    `;
    if (!lock?.acquired) {
      throw new ConflictException({
        code: 'HR_IMPORT_IN_PROGRESS',
        message: 'Another HR import is already in progress.',
        retryable: true,
      });
    }
    const result = await reconcileHrImportRows(tx, dependencies, validatedRows, feed);
    const issues = [...baseSummary.issues, ...result.issues];
    return finalizeHrImportRun(
      dependencies.auditHelper,
      {
        ...baseSummary,
        ...result,
        skippedRows: baseSummary.skippedRows + result.skippedRows,
        errorCount: issues.length,
        errors: issues.map((issue) => issue.message),
        issues,
      },
      tx,
    );
  }, LONG_TRANSACTION_OPTIONS);
}

/** An accepted request that breaks leaves a run behind, or readiness keeps showing the last good one. */
function recordFailedRun(
  dependencies: HrImportRunDependencies,
  baseSummary: HrImportRunSummary,
  error: unknown,
) {
  const message = error instanceof Error ? error.message : 'Unknown HR import error';
  return dependencies.prisma.$transaction((tx) =>
    finalizeHrImportRun(
      dependencies.auditHelper,
      {
        ...baseSummary,
        errorCount: baseSummary.issues.length + 1,
        errors: [...baseSummary.errors, message],
      },
      tx,
    ),
  );
}

function isImportInProgress(error: ConflictException): boolean {
  const response = error.getResponse();
  return (
    typeof response === 'object' && 'code' in response && response.code === 'HR_IMPORT_IN_PROGRESS'
  );
}

export async function runHrImport(
  dependencies: HrImportRunDependencies,
  token: string | string[] | undefined,
  payload: unknown,
) {
  assertIntegrationToken(token, 'HR_IMPORT_TOKEN', 'dev-hr-token');
  const parsedPayload = parseRequest(HrImportPayloadSchema, payload);
  const emptySummary: HrImportRunSummary = {
    source: parsedPayload.source,
    sourceFile: parsedPayload.sourceFile ?? null,
    totalRows: 0,
    createdRows: 0,
    updatedRows: 0,
    unchangedRows: 0,
    skippedRows: 0,
    errorCount: 0,
    errors: [],
    issues: [],
    termsAppended: [],
    reviewRequired: [],
    missingFromFeed: { count: 0, externalIds: [] },
    supervisorsWithoutApprovalRole: [],
  };

  let rows: ParsedHrImportRow[] = [];
  if (parsedPayload.source === 'API') {
    try {
      rows = await dependencies.provider.fetchMasterRecords();
    } catch (error) {
      await recordFailedRun(dependencies, emptySummary, error);
      throw error;
    }
  } else {
    try {
      rows = parseHrImportCsv(parsedPayload.csv ?? '');
    } catch (error) {
      throw new BadRequestException(
        `Invalid HR CSV payload: ${error instanceof Error ? error.message : 'parse error'}`,
      );
    }
  }
  if (rows.length === 0) {
    throw new BadRequestException({
      code: 'HR_IMPORT_EMPTY',
      message: 'The HR data contains no records. Send a file with at least one person.',
    });
  }

  const { rows: validatedRows, issues, errors } = validateHrImportRows(rows);
  if (validatedRows.length === 0) {
    throw new BadRequestException({
      code: 'HR_IMPORT_VALIDATION_FAILED',
      message: 'HR import payload validation failed.',
      errors,
    });
  }
  const baseSummary: HrImportRunSummary = {
    ...emptySummary,
    totalRows: rows.length,
    skippedRows: rows.length - validatedRows.length,
    errorCount: issues.length,
    errors,
    issues,
  };
  const feed = new Set(rows.map((row) => row.externalId));

  try {
    return await importRowsInTransaction(dependencies, validatedRows, feed, baseSummary);
  } catch (error) {
    if (!(error instanceof ConflictException)) {
      return recordFailedRun(dependencies, baseSummary, error);
    }
    // The other import records its own run; every other conflict is this one's failure.
    if (!isImportInProgress(error)) await recordFailedRun(dependencies, baseSummary, error);
    throw error;
  }
}
