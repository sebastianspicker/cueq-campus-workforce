/** Sensitive reads: who looked at which part of somebody else's personnel record. */
import type { Prisma } from '@cueq/database';
import type { AuditHelper } from '../audit/public.js';

/** Paging through a list must not flood the log. */
const REPEAT_WINDOW_MS = 15 * 60_000;

export async function recordPersonnelReads(
  db: Pick<Prisma.TransactionClient, 'auditEntry'>,
  audit: Pick<AuditHelper, 'appendAuditMany'>,
  actorId: string,
  subjectIds: string[],
  part:
    | 'profile'
    | 'relationships'
    | 'profile-changes'
    | 'outbound'
    | 'employment'
    | 'documents'
    | 'absences'
    | 'closing',
) {
  const others = [...new Set(subjectIds)].filter((id) => id !== actorId);
  if (!others.length) return;
  const action = 'PERSONNEL_RECORD_READ';
  const entityType = 'PersonnelRecord';
  const recent = await db.auditEntry.findMany({
    where: {
      actorId,
      action,
      entityType,
      entityId: { in: others },
      timestamp: { gt: new Date(Date.now() - REPEAT_WINDOW_MS) },
      after: { path: ['part'], equals: part },
    },
    select: { entityId: true },
  });
  const logged = new Set(recent.map((entry) => entry.entityId));
  await audit.appendAuditMany(
    others
      .filter((id) => !logged.has(id))
      .map((entityId) => ({ actorId, action, entityType, entityId, after: { part } })),
  );
}
