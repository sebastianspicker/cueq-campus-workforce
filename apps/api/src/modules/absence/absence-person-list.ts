/** The absences of another person, which HR needs to enter and correct them. */
import type { Prisma, Role } from '@cueq/database';
import { PersonAbsenceQuerySchema } from '@cueq/contracts';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { cursorPage, cursorWhere } from '../../persistence/queries/cursor-page.js';
import type { AuditHelper } from '../audit/public.js';
import { recordPersonnelReads } from '../people/public.js';
import { canSeeAbsenceNote, toAbsenceResponse } from './absence-response.mapper.js';

export async function listPersonAbsences(
  db: Pick<Prisma.TransactionClient, 'absence' | 'auditEntry'>,
  audit: Pick<AuditHelper, 'appendAuditMany'>,
  actor: { id: string; role: Role },
  query: unknown,
) {
  const parsed = parseRequest(PersonAbsenceQuerySchema, query);
  const absences = await db.absence.findMany({
    where: {
      personId: parsed.personId,
      assignmentId: parsed.assignmentId,
      status: parsed.status,
      startDate: parsed.to ? { lte: new Date(parsed.to) } : undefined,
      endDate: parsed.from ? { gte: new Date(parsed.from) } : undefined,
      AND: [cursorWhere('startDate', parsed.cursor)],
    },
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    take: parsed.limit + 1,
  });
  await recordPersonnelReads(db, audit, actor.id, [parsed.personId], 'absences');
  return cursorPage(
    absences,
    parsed.limit,
    'startDate',
    (row) => row.startDate,
    (row) => toAbsenceResponse(row, canSeeAbsenceNote(actor, actor.id, row)),
  );
}
