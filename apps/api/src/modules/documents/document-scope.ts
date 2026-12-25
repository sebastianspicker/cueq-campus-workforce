/** Identical explicit-grant authorization for metadata, objects and acknowledgements. */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import type { HrCapability } from '@cueq/contracts';
import {
  activeGrantSql,
  berlinToday,
  currentTermSql,
  grantsSql,
  utcSql,
} from '../../application/authorization/current-staff.js';

type Client = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Terms of an appointment a by how close they are: in force, next to come, last to have ended. */
function nearestTermFirst(now: Date): Prisma.Sql {
  const today = utcSql(berlinToday(now));
  const start = Prisma.sql`GREATEST(t."effectiveFrom", a."employmentStartDate")`;
  // An imported term can be open although its appointment has ended.
  const end = Prisma.sql`LEAST(t."effectiveTo", a."employmentEndDate" + INTERVAL '1 day')`;
  return Prisma.sql`CASE WHEN ${start} > ${today} THEN 1 WHEN ${end} <= ${today} THEN 2 ELSE 0 END,
    CASE WHEN ${start} > ${today} THEN ${start} END, ${end} DESC, t.id`;
}

/**
 * The enclosing query must bind personnel_documents as d. Rights follow the person: the units of
 * today's terms, or without any the unit of the nearest term. Only for a person without terms
 * the unit stored with the document counts.
 * Withdrawn documents stay visible to those who may manage them.
 */
export function documentScope(actorId: string, capability: HrCapability): Prisma.Sql {
  const now = new Date();
  /** The person's terms in force today, as in personnelScope. */
  const currentTerms = Prisma.sql`FROM employment_assignments a
    JOIN employment_terms t ON t."assignmentId" = a.id
    WHERE a."personId" = d."personId" AND ${currentTermSql(now)}`;
  const visible =
    capability === 'documents.manage'
      ? Prisma.sql`TRUE`
      : Prisma.sql`(d."withdrawnAt" IS NULL OR ${documentScope(actorId, 'documents.manage')})`;
  return Prisma.sql`${visible} AND EXISTS (SELECT 1 FROM ${grantsSql(now)}
    WHERE g."granteeId" = ${actorId} AND g.capability = ${capability}
      AND ${activeGrantSql(now)}
      AND (g.scope = 'GLOBAL' OR (g.scope = 'SELF' AND d."personId" = ${actorId})
        OR (g.scope = 'PERSON' AND g."targetId" = d."personId")
        OR (g.scope = 'ORGANIZATION' AND (
          EXISTS (SELECT 1 ${currentTerms} AND t."organizationUnitId" = g."targetId")
          OR (NOT EXISTS (SELECT 1 ${currentTerms}) AND g."targetId" = COALESCE(
            (SELECT t."organizationUnitId" FROM employment_assignments a
              JOIN employment_terms t ON t."assignmentId" = a.id
              WHERE a."personId" = d."personId" ORDER BY ${nearestTermFirst(now)} LIMIT 1),
            d."organizationUnitId"))))))`;
}
export async function hasDocumentScope(
  tx: Client,
  actorId: string,
  capability: HrCapability,
  documentId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT d.id FROM personnel_documents d WHERE d.id = ${documentId} AND ${documentScope(actorId, capability)} LIMIT 1`,
  );
  return rows.length > 0;
}

export async function assertDocumentScope(
  tx: Client,
  actorId: string,
  capability: HrCapability,
  documentId: string,
) {
  if (!(await hasDocumentScope(tx, actorId, capability, documentId)))
    throw new ForbiddenException('Document is unavailable in the authorized scope.');
}

/**
 * Authorize the selected appointment and return the unit to store with a new document: the unit
 * of its current term, else of the next future one, else of the last ended one.
 */
export async function assertDocumentCreationScope(
  tx: Client,
  actorId: string,
  personId: string,
  assignmentId: string,
): Promise<string> {
  const rows = await tx.$queryRaw<Array<{ organizationUnitId: string | null }>>(Prisma.sql`
    SELECT d."organizationUnitId" FROM (
      SELECT a."personId", t."organizationUnitId" FROM employment_assignments a
      LEFT JOIN employment_terms t ON t."assignmentId" = a.id
      WHERE a.id = ${assignmentId} AND a."personId" = ${personId}
      ORDER BY ${nearestTermFirst(new Date())}
      LIMIT 1
    ) d WHERE ${documentScope(actorId, 'documents.manage')}
  `);
  const [row] = rows;
  if (!row) throw new ForbiddenException('Document is unavailable in the authorized scope.');
  if (!row.organizationUnitId)
    throw new ConflictException({
      code: 'ASSIGNMENT_WITHOUT_TERMS',
      message:
        'This appointment has no employment terms. Add terms to the appointment, then file the document.',
    });
  return row.organizationUnitId;
}
