/** Computes the closing checklist and answers the access-controlled reads of it. */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, type Prisma } from '@cueq/database';
import { CursorQuerySchema } from '@cueq/contracts';
import { generateClosingChecklist, type ChecklistFinding } from '@cueq/domain';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuthenticatedIdentity } from '../../platform/auth/auth.types.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { toCoreClosingStatus } from '../../platform/transactions/closing-lock.helper.js';
import {
  calculateClosingChecklistMetrics,
  withPersonNames,
  type ChecklistPeriod,
  type ClosingDb,
} from './closing-checklist-metrics.js';
import { checklistFindingPage } from './closing-checklist-findings.js';
import { MAX_CHECKLIST_FINDINGS } from './closing-checklist-rules.js';
import type { EventOutboxHelper } from '../audit/public.js';
import { CLOSING_READ_ROLES, type PersonHelper } from '../people/public.js';
import type { TimeThresholdPolicyHelper } from '../policy/public.js';
import type { TimeAccountsPort } from '../attendance/public.js';
import { LONG_TRANSACTION_OPTIONS } from '../../platform/transactions/transaction-options.js';

export type ClosingChecklistDependencies = {
  prisma: PrismaService;
  personHelper: Pick<PersonHelper, 'personForUser'>;
  eventOutboxHelper: Pick<EventOutboxHelper, 'enqueueDomainEvent'>;
  timeThresholdPolicyHelper: Pick<TimeThresholdPolicyHelper, 'getThresholdsAt'>;
  timeAccounts: Pick<TimeAccountsPort, 'reviewForClosing'>;
};

export type ClosingChecklist = ReturnType<typeof generateClosingChecklist>;

export type ClosingChecklistResponse = ClosingChecklist & {
  closingPeriodId: string;
  status: 'OPEN' | 'REVIEW' | 'APPROVED' | 'EXPORTED';
};

/**
 * Computes the checklist with the caller's transaction only, so it cannot wait for a second
 * connection. Takes no locks: a caller that decides something holds them already.
 */
export async function evaluateClosingChecklist(
  dependencies: ClosingChecklistDependencies,
  db: ClosingDb,
  period: ChecklistPeriod,
) {
  const { metrics, findings } = await calculateClosingChecklistMetrics(
    db,
    period,
    (instant) => dependencies.timeThresholdPolicyHelper.getThresholdsAt(instant, db),
    dependencies.timeAccounts,
  );
  const shown = await withPersonNames(
    db,
    Object.fromEntries(
      Object.entries(findings).map(([code, list]) => [code, list.slice(0, MAX_CHECKLIST_FINDINGS)]),
    ),
  );
  return { checklist: generateClosingChecklist(metrics, shown), findings };
}

export async function executeClosingChecklist(
  dependencies: ClosingChecklistDependencies,
  user: AuthenticatedIdentity,
  closingPeriodId: string,
): Promise<ClosingChecklistResponse> {
  return readChecklist(dependencies, user, closingPeriodId, async (db, period) => {
    const { checklist } = await evaluateClosingChecklist(dependencies, db, period);
    return {
      closingPeriodId: period.id,
      status: toCoreClosingStatus(period.status),
      ...checklist,
    };
  });
}

export async function executeClosingChecklistFindings(
  dependencies: ClosingChecklistDependencies,
  user: AuthenticatedIdentity,
  closingPeriodId: string,
  code: string,
  query: unknown,
): Promise<{ items: ChecklistFinding[]; nextCursor: string | null }> {
  const page = parseRequest(CursorQuerySchema, query);
  return readChecklist(dependencies, user, closingPeriodId, async (db, period) => {
    const { checklist, findings } = await evaluateClosingChecklist(dependencies, db, period);
    if (!checklist.items.some((item) => item.code === code)) {
      throw new NotFoundException('Checklist item not found.');
    }
    const result = checklistFindingPage(findings[code] ?? [], period.periodStart, page);
    const named = await withPersonNames(db, { [code]: result.items });
    return { items: named[code] ?? [], nextCursor: result.nextCursor };
  });
}

/** Runs a read of one period on a consistent snapshot, without blocking anyone who writes. */
async function readChecklist<T>(
  dependencies: ClosingChecklistDependencies,
  user: AuthenticatedIdentity,
  closingPeriodId: string,
  read: (db: Prisma.TransactionClient, period: ChecklistPeriod) => Promise<T>,
): Promise<T> {
  const actor = await dependencies.personHelper.personForUser(user);
  if (!CLOSING_READ_ROLES.has(user.role)) {
    throw new ForbiddenException('Role does not permit reading closing checklist details.');
  }

  return dependencies.prisma.$transaction(
    async (tx) => {
      const period = await tx.closingPeriod.findUnique({ where: { id: closingPeriodId } });
      if (!period) throw new NotFoundException('Closing period not found.');
      assertClosingChecklistAccess(user, actor.organizationUnitId, period);
      return read(tx, period);
    },
    { ...LONG_TRANSACTION_OPTIONS, isolationLevel: 'RepeatableRead' },
  );
}

function assertClosingChecklistAccess(
  user: AuthenticatedIdentity,
  actorOrganizationUnitId: string,
  period: ChecklistPeriod,
): void {
  if (user.role !== Role.TEAM_LEAD || period.organizationUnitId === actorOrganizationUnitId) return;

  throw new ForbiddenException('Team leads can only access closing checklist in their own unit.');
}

/** Tells webhook receivers that open errors stop a period; not sent when someone merely looks. */
export async function emitChecklistViolation(
  eventOutboxHelper: Pick<EventOutboxHelper, 'enqueueDomainEvent'>,
  period: ChecklistPeriod,
  checklist: ClosingChecklist,
  db?: ClosingDb,
): Promise<void> {
  const checklistCodes = checklist.items
    .filter((item) => item.severity === 'ERROR' && item.status === 'OPEN')
    .map((item) => item.code);
  if (checklistCodes.length === 0) return;

  await eventOutboxHelper.enqueueDomainEvent(
    {
      eventType: 'violation.detected',
      aggregateType: 'ClosingPeriod',
      aggregateId: period.id,
      payload: {
        checklistCodes,
        periodStart: period.periodStart.toISOString(),
        periodEnd: period.periodEnd.toISOString(),
      },
    },
    db,
  );
}
