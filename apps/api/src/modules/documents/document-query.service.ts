/** Restricted document data is removed in SQL before applying page limits. */
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@cueq/database';
import { CursorQuerySchema, PersonnelDocumentQuerySchema } from '@cueq/contracts';
import { PrismaService } from '../../persistence/prisma.service.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { cursorPage, cursorSqlWhere, cursorWhere } from '../../persistence/queries/cursor-page.js';
import { AuditHelper } from '../audit/public.js';
import { personNames, recordPersonnelReads } from '../people/public.js';
import { assertDocumentScope, documentScope, hasDocumentScope } from './document-scope.js';

@Injectable()
export class DocumentQueryService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  async list(actorId: string, query: unknown) {
    const input = parseRequest(PersonnelDocumentQuerySchema, query);
    const personId = input.personId ?? actorId;
    const assignment = input.assignmentId
      ? Prisma.sql`AND d."assignmentId" = ${input.assignmentId}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      Array<Prisma.PersonnelDocumentGetPayload<object>>
    >(Prisma.sql`
      SELECT d.* FROM personnel_documents d WHERE d."personId" = ${personId} ${assignment}
        AND ${documentScope(actorId, 'documents.read')}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`d."createdAt"`, Prisma.sql`d.id`, input.cursor)}
      ORDER BY d."createdAt", d.id LIMIT ${input.limit + 1}
    `);
    await this.recordReads(
      actorId,
      rows.slice(0, input.limit).map((row) => row.personId),
    );
    return cursorPage(
      await this.named(rows),
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  /** Documents whose retention period is over and that are still to be withdrawn, for managers. */
  async retentionDue(actorId: string, query: unknown) {
    const input = parseRequest(CursorQuerySchema, query);
    const rows = await this.prisma.$queryRaw<
      Array<Prisma.PersonnelDocumentGetPayload<object>>
    >(Prisma.sql`
      SELECT d.* FROM personnel_documents d WHERE d."retainUntil" < ${new Date()}
        AND d."withdrawnAt" IS NULL
        AND ${documentScope(actorId, 'documents.read')}
        AND ${documentScope(actorId, 'documents.manage')}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`d."createdAt"`, Prisma.sql`d.id`, input.cursor)}
      ORDER BY d."createdAt", d.id LIMIT ${input.limit + 1}
    `);
    await this.recordReads(
      actorId,
      rows.slice(0, input.limit).map((row) => row.personId),
    );
    return cursorPage(
      await this.named(rows),
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      (r) => r,
    );
  }

  async detail(actorId: string, documentId: string) {
    await assertDocumentScope(this.prisma, actorId, 'documents.read', documentId);
    const { versions, ...document } = await this.prisma.personnelDocument.findUniqueOrThrow({
      where: { id: documentId },
      include: { versions: { orderBy: { version: 'desc' }, take: 1, select: { version: true } } },
    });
    await this.recordReads(actorId, [document.personId]);
    const [named] = await this.named([document]);
    return { ...named, latestVersion: versions[0]?.version ?? 0 };
  }

  async versions(actorId: string, documentId: string, query: unknown) {
    await assertDocumentScope(this.prisma, actorId, 'documents.read', documentId);
    const input = parseRequest(CursorQuerySchema, query);
    const { personId } = await this.prisma.personnelDocument.findUniqueOrThrow({
      where: { id: documentId },
      select: { personId: true },
    });
    await this.recordReads(actorId, [personId]);
    // Whether the person concerned acknowledged is shown to those who manage the document.
    const subjectId = (await hasDocumentScope(this.prisma, actorId, 'documents.manage', documentId))
      ? personId
      : null;
    const rows = await this.prisma.personnelDocumentVersion.findMany({
      where: { documentId, ...cursorWhere('createdAt', input.cursor) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: input.limit + 1,
      select: {
        id: true,
        documentId: true,
        version: true,
        checksum: true,
        mimeType: true,
        sizeBytes: true,
        createdAt: true,
        acknowledgements: {
          where: { actorId: { in: subjectId ? [actorId, subjectId] : [actorId] } },
          select: { actorId: true, acknowledgedAt: true },
        },
      },
    });
    return cursorPage(
      rows,
      input.limit,
      'createdAt',
      (r) => r.createdAt,
      ({ acknowledgements, ...row }) => {
        const by = (id: string) =>
          acknowledgements.find((a) => a.actorId === id)?.acknowledgedAt.toISOString() ?? null;
        return {
          ...row,
          acknowledgedAt: by(actorId),
          ...(subjectId ? { subjectAcknowledgedAt: by(subjectId) } : {}),
        };
      },
    );
  }
  /** Adds the names behind the two ids every document answer carries. */
  private async named<T extends { personId: string; assignmentId: string }>(rows: T[]) {
    if (!rows.length) return [];
    const names = await personNames(
      this.prisma,
      rows.map((row) => row.personId),
    );
    const appointments = await this.prisma.employmentAssignment.findMany({
      where: { id: { in: rows.map((row) => row.assignmentId) } },
      select: { id: true, label: true },
    });
    const labels = new Map(appointments.map((a) => [a.id, a.label]));
    return rows.map((row) => ({
      ...row,
      personName: names.get(row.personId) ?? '',
      assignmentLabel: labels.get(row.assignmentId) ?? '',
    }));
  }

  /** Titles, dates and acknowledgements already say something about a person. */
  private recordReads(actorId: string, personIds: string[]) {
    return recordPersonnelReads(this.prisma, this.audit, actorId, personIds, 'documents');
  }
}
