import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
/** Bounded personnel projections, filtered before pagination by explicit grants. */
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import {
  CursorQuerySchema,
  OutboundChangesQuerySchema,
  PersonnelQuerySchema,
  ProfileChangesQuerySchema,
} from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import {
  activeGrantSql,
  currentTermSql,
  grantsSql,
} from '../../application/authorization/current-staff.js';
import { cursorPage, cursorSqlWhere, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { assertPersonnelScope, personnelScope } from './personnel-scope.js';
import { AuditHelper } from '../audit/public.js';
import { recordPersonnelReads } from './personnel-read-audit.js';
import { personNames } from './person-names.js';

/** Every word has to occur in the first or the last name; LIKE wildcards count as text. */
function nameSearch(search = '') {
  const words = search.split(/\s+/).filter(Boolean);
  if (!words.length) return Prisma.empty;
  return Prisma.join(
    words.map((word) => {
      const pattern = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
      return Prisma.sql`AND (p."firstName" ILIKE ${pattern} OR p."lastName" ILIKE ${pattern})`;
    }),
    ' ',
  );
}

@Injectable()
export class PersonnelQueryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  async directory(actorId: string, query: unknown) {
    const input = parseRequest(PersonnelQuerySchema, query);
    const now = new Date();
    const search = nameSearch(input.search);
    const unit = input.organizationUnitId
      ? Prisma.sql`AND EXISTS (SELECT 1 FROM employment_assignments a JOIN employment_terms t ON t."assignmentId" = a.id WHERE a."personId" = p.id AND t."organizationUnitId" = ${input.organizationUnitId} AND ${currentTermSql(now)})`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; firstName: string; lastName: string; createdAt: Date }>
    >(Prisma.sql`
      SELECT p.id, p."firstName", p."lastName", p."createdAt" FROM persons p
      WHERE ${personnelScope(actorId, 'personnel.read')} ${search} ${unit}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`p."createdAt"`, Prisma.sql`p.id`, input.cursor)}
      ORDER BY p."createdAt", p.id LIMIT ${input.limit + 1}
    `);
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  async organizations(actorId: string, query: unknown) {
    const input = parseRequest(CursorQuerySchema, query);
    const now = new Date();
    const scope = (unit: Prisma.Sql) =>
      Prisma.sql`EXISTS (SELECT 1 FROM ${grantsSql(now)} WHERE g."granteeId" = ${actorId} AND g.capability = 'personnel.read' AND ${activeGrantSql(now)} AND (g.scope = 'GLOBAL' OR (g.scope = 'ORGANIZATION' AND g."targetId" = ${unit}) OR (g.scope IN ('SELF','PERSON') AND EXISTS (SELECT 1 FROM employment_assignments a JOIN employment_terms t ON t."assignmentId" = a.id WHERE a."personId" = CASE WHEN g.scope = 'SELF' THEN ${actorId} ELSE g."targetId" END AND t."organizationUnitId" = ${unit} AND ${currentTermSql(now)}))))`;
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; name: string; parentId: string | null; createdAt: Date }>
    >(Prisma.sql`
      SELECT o.id, o.name, o."createdAt", CASE WHEN ${scope(Prisma.sql`o."parentId"`)} THEN o."parentId" ELSE NULL END AS "parentId"
      FROM organization_units o WHERE ${scope(Prisma.sql`o.id`)}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`o."createdAt"`, Prisma.sql`o.id`, input.cursor)}
      ORDER BY o."createdAt", o.id LIMIT ${input.limit + 1}
    `);
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  async profile(actorId: string, personId: string) {
    await assertPersonnelScope(this.prisma, actorId, 'personnel.read', personId);
    const person = await this.prisma.person.findUniqueOrThrow({
      where: { id: personId },
      select: { id: true, firstName: true, lastName: true },
    });
    // The field vocabulary is fixed at six keys; no arbitrary unbounded attributes.
    const fields = await this.prisma.personnelField.findMany({
      where: { personId },
      take: 7,
      select: {
        key: true,
        value: true,
        ownerSystemId: true,
        revision: true,
        sourceRevision: true,
        updatedAt: true,
      },
    });
    await recordPersonnelReads(this.prisma, this.audit, actorId, [personId], 'profile');
    return { ...person, fields };
  }

  async changes(actorId: string, query: unknown) {
    const input = parseRequest(ProfileChangesQuerySchema, query);
    const person = input.personId ? Prisma.sql`AND p.id = ${input.personId}` : Prisma.empty;
    const status = input.status
      ? Prisma.sql`AND r.status = ${input.status}::"ProfileChangeStatus"`
      : Prisma.empty;
    const ids = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT r.id FROM profile_change_requests r JOIN persons p ON p.id = r."personId"
      WHERE (${personnelScope(actorId, 'profile.approve')} OR (p.id = ${actorId} AND ${personnelScope(actorId, 'profile.request')}))
        ${person} ${status} AND ${cursorSqlWhere('createdAt', Prisma.sql`r."createdAt"`, Prisma.sql`r.id`, input.cursor)}
      ORDER BY r."createdAt", r.id LIMIT ${input.limit + 1}
    `);
    const rows = await this.prisma.profileChangeRequest.findMany({
      where: { id: { in: ids.map((r) => r.id) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    // The requested values are contact data.
    await recordPersonnelReads(
      this.prisma,
      this.audit,
      actorId,
      rows.slice(0, input.limit).map((r) => r.personId),
      'profile-changes',
    );
    const names = await personNames(
      this.prisma,
      rows.map((r) => r.personId),
    );
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => ({ ...r, personName: names.get(r.personId) ?? '' }),
    );
  }

  async relationships(actorId: string, personId: string, query: unknown) {
    await assertPersonnelScope(this.prisma, actorId, 'personnel.read', personId);
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        subjectPersonId: string;
        relatedPersonId: string;
        kind: string;
        effectiveFrom: Date;
        effectiveTo: Date | null;
        createdAt: Date;
        relatedPersonName: string;
      }>
    >(Prisma.sql`
      SELECT r.*, p."firstName" || ' ' || p."lastName" AS "relatedPersonName"
      FROM personnel_relationships r JOIN persons p ON p.id = r."relatedPersonId"
      WHERE r."subjectPersonId" = ${personId} AND ${personnelScope(actorId, 'personnel.read')}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`r."createdAt"`, Prisma.sql`r.id`, input.cursor)}
      ORDER BY r."createdAt", r.id LIMIT ${input.limit + 1}
    `);
    await recordPersonnelReads(this.prisma, this.audit, actorId, [personId], 'relationships');
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  async sources(query: unknown) {
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.hrSourceSystem.findMany({
      where: cursorWhere('createdAt', input.cursor),
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  /** What a connector needs to continue after losing its own state. */
  async sourceRecords(sourceSystemId: string, query: unknown) {
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.externalHrRecord.findMany({
      where: { sourceSystemId, ...cursorWhere('createdAt', input.cursor) },
      select: {
        id: true,
        externalRecordId: true,
        personId: true,
        revision: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    const names = await personNames(
      this.prisma,
      rows.map((r) => r.personId),
    );
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => ({ ...r, personName: names.get(r.personId) ?? '' }),
    );
  }

  async outbound(actorId: string, sourceSystemId: string, query: unknown) {
    const input = parseRequest(OutboundChangesQuerySchema, query);
    const rows = await this.prisma.personnelChangeOutbox.findMany({
      where: { sourceSystemId, status: input.status, ...cursorWhere('createdAt', input.cursor) },
      include: {
        request: {
          select: { personId: true, fieldKey: true, requestedValue: true, expectedRevision: true },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
    });
    await recordPersonnelReads(
      this.prisma,
      this.audit,
      actorId,
      rows.slice(0, input.limit).map((r) => r.request.personId),
      'outbound',
    );
    const names = await personNames(
      this.prisma,
      rows.map((r) => r.request.personId),
    );
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => ({
        ...r,
        request: { ...r.request, personName: names.get(r.request.personId) ?? '' },
      }),
    );
  }
}
