/** Compatibility imports initialize appointments without rewriting effective history. */
import { Prisma } from '@prisma/client';

export class EmploymentImportConflict extends Error {
  constructor(readonly personIds: string[]) {
    super(
      `A new legacy appointment would change a locked closing population for person ids ${personIds.join(', ')}.`,
    );
    this.name = 'EmploymentImportConflict';
  }
}

/** Called after identity/supervisor writes, within the same locked transaction. */
export async function reconcileLegacyEmployment(tx: Prisma.TransactionClient, personIds: string[]) {
  // Columns hold UTC without a zone. Prisma binds a Date as timestamptz, so convert it to UTC here:
  // the database clock, or the bare parameter, would follow the session's time zone.
  const now = Prisma.sql`(${new Date()}::timestamptz AT TIME ZONE 'UTC')`;
  for (let offset = 0; offset < personIds.length; offset += 500) {
    const ids = personIds.slice(offset, offset + 500);
    if (!ids.length) continue;
    const closedPopulation = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT p.id FROM persons p
      WHERE p.id IN (${Prisma.join(ids)})
        AND NOT EXISTS (SELECT 1 FROM employment_assignments a WHERE a."personId" = p.id)
        AND EXISTS (SELECT 1 FROM closing_periods c
          WHERE c.status <> 'OPEN'
            AND (c."organizationUnitId" IS NULL OR c."organizationUnitId" = p."organizationUnitId")
            AND (p."employmentStartDate" IS NULL OR p."employmentStartDate" <= c."periodEnd")
            AND (p."employmentEndDate" IS NULL OR p."employmentEndDate" + INTERVAL '1 day' > c."periodStart"))
    `);
    if (closedPopulation.length)
      throw new EmploymentImportConflict(closedPopulation.map((person) => person.id));
    // No synthetic dates or employment values: preserve nullable legacy metadata.
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO employment_assignments (id, "personId", "sourceSystem", "externalAppointmentId", label, legacy, "employmentStartDate", "employmentEndDate", "createdAt", "updatedAt")
      SELECT 'c' || substr(md5('cueq:assignment:' || p.id), 1, 24), p.id, 'legacy-hr', p.id,
        'Legacy appointment', TRUE, p."employmentStartDate", p."employmentEndDate", p."createdAt", ${now}
      FROM persons p WHERE p.id IN (${Prisma.join(ids)})
      AND NOT EXISTS (SELECT 1 FROM employment_assignments a WHERE a."personId" = p.id)
      ON CONFLICT (id) DO NOTHING
    `);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO employment_terms (id, "assignmentId", "organizationUnitId", "supervisorId", "workTimeModelId", "weeklyHours", "dailyTargetHours", "workingDays", "employmentGroupId", "holidayCalendarId", "policyReferences", "createdAt")
      SELECT 'c' || substr(md5('cueq:term:' || p.id), 1, 24), a.id, p."organizationUnitId", p."supervisorId", p."workTimeModelId", m."weeklyHours", m."dailyTargetHours", ARRAY[1,2,3,4,5],
        'cd98873a4d3da5b3a0370703a', 'ce1c57004d19635e7cd5ada1d', '{"leave":"leave-tvl-default@1","origin":"legacy-reference"}'::jsonb, p."createdAt"
      FROM persons p JOIN employment_assignments a ON a."personId" = p.id AND a.legacy = TRUE
      LEFT JOIN work_time_models m ON m.id = p."workTimeModelId"
      WHERE p.id IN (${Prisma.join(ids)}) AND NOT EXISTS (SELECT 1 FROM employment_terms t WHERE t."assignmentId" = a.id)
      ON CONFLICT (id) DO NOTHING
    `);
  }
}
