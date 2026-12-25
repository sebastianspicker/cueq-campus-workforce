/** Recipient-only generic inbox with resource authorization rechecked before pagination. */
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InboxQuerySchema, type InboxWaiting } from '@cueq/contracts';
import { Prisma, WorkflowStatus } from '@cueq/database';
import { PrismaService } from '../../persistence/prisma.service.js';
import { cursorPage, cursorSqlWhere } from '../../persistence/queries/cursor-page.js';
import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import { AuditHelper } from '../audit/public.js';
import { currentStaffSql } from '../../application/authorization/current-staff.js';
import { documentScope } from '../documents/public.js';
import { lifecycleTaskScope } from './lifecycle-scope.js';

type InboxRow = {
  id: string;
  resourceType: string;
  resourceId: string;
  messageCode: string;
  title?: string | null;
  readAt: Date | null;
  createdAt: Date;
};

/** Notices about other people end with one's last appointment, like the rights behind them. */
function notificationScope(actorId: string) {
  const worksHere = currentStaffSql(Prisma.sql`me.id`, new Date());
  return Prisma.sql`(
    (n."resourceType" = 'LifecycleTask' AND EXISTS (
      SELECT 1 FROM lifecycle_tasks t
      JOIN lifecycle_instances i ON i.id = t."instanceId"
      WHERE t.id = n."resourceId" AND i.status <> 'CANCELLED'
        AND ${lifecycleTaskScope(actorId)}
    ))
    OR (n."resourceType" = 'PersonnelDocument' AND EXISTS (
      SELECT 1 FROM personnel_documents d
      WHERE d.id = n."resourceId" AND ${documentScope(actorId, 'documents.read')}
    ))
    OR (n."resourceType" = 'Roster' AND EXISTS (
      SELECT 1 FROM rosters r WHERE r.id = n."resourceId" AND r.status <> 'DRAFT'
    ))
    OR (n."resourceType" = 'WorkflowInstance' AND EXISTS (
      SELECT 1 FROM workflow_instances w JOIN persons me ON me.id = ${actorId}
      WHERE w.id = n."resourceId" AND (
        (me.role IN ('HR', 'ADMIN') AND ${worksHere})
        OR me.id IN (w."requesterId", w."subjectPersonId", w."approverId",
          w."requestPayload"->>'toPersonId')
        OR w."delegationTrail" @> to_jsonb(me.id)
      )
    ))
    OR (n."resourceType" = 'Absence' AND EXISTS (
      SELECT 1 FROM absences a JOIN persons me ON me.id = ${actorId}
      WHERE a.id = n."resourceId" AND a.status <> 'CANCELLED' AND ${worksHere} AND (
        me.role IN ('TEAM_LEAD', 'HR', 'ADMIN')
        OR EXISTS (SELECT 1 FROM employment_terms t
          WHERE t."assignmentId" = a."assignmentId" AND t."supervisorId" = me.id)
      )
    ))
  )`;
}

/** The scope above has already let the recipient see the resource. */
const resourceTitle = Prisma.sql`CASE n."resourceType"
  WHEN 'LifecycleTask' THEN (SELECT t.title FROM lifecycle_tasks t WHERE t.id = n."resourceId")
  WHEN 'PersonnelDocument'
    THEN (SELECT d.title FROM personnel_documents d WHERE d.id = n."resourceId")
  WHEN 'Roster' THEN (SELECT u.name FROM rosters r
    JOIN organization_units u ON u.id = r."organizationUnitId" WHERE r.id = n."resourceId")
  WHEN 'WorkflowInstance' THEN (SELECT p."firstName" || ' ' || p."lastName"
    FROM workflow_instances w JOIN persons p ON p.id = COALESCE(w."subjectPersonId", w."requesterId")
    WHERE w.id = n."resourceId")
  WHEN 'Absence' THEN (SELECT p."firstName" || ' ' || p."lastName"
    FROM absences a JOIN persons p ON p.id = a."personId" WHERE a.id = n."resourceId")
END`;

function inboxDto(row: InboxRow) {
  return {
    id: row.id,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    messageCode: row.messageCode,
    title: row.title,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class InboxService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditHelper) private readonly audit: AuditHelper,
  ) {}

  /** Newest first, so that a new notification is on the first page. */
  async list(actorId: string, query: unknown) {
    const input = parseRequest(InboxQuerySchema, query);
    const rows = await this.prisma.$queryRaw<InboxRow[]>(Prisma.sql`
      SELECT n.id, n."resourceType", n."resourceId", n."messageCode", n."readAt", n."createdAt",
        ${resourceTitle} AS title
      FROM inbox_notifications n
      WHERE n."recipientId" = ${actorId} AND ${notificationScope(actorId)}
        AND ${input.unread === 'true' ? Prisma.sql`n."readAt" IS NULL` : Prisma.sql`TRUE`}
        AND ${cursorSqlWhere('createdAt', Prisma.sql`n."createdAt"`, Prisma.sql`n.id`, input.cursor, 'desc')}
      ORDER BY n."createdAt" DESC, n.id DESC
      LIMIT ${input.limit + 1}
    `);
    return cursorPage(rows, input.limit, 'createdAt', (row) => row.createdAt, inboxDto);
  }

  async waiting(actorId: string): Promise<InboxWaiting> {
    const [requests, [unread]] = await Promise.all([
      this.prisma.workflowInstance.count({
        where: {
          approverId: actorId,
          status: {
            in: [WorkflowStatus.SUBMITTED, WorkflowStatus.PENDING, WorkflowStatus.ESCALATED],
          },
        },
      }),
      this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS count FROM inbox_notifications n
        WHERE n."recipientId" = ${actorId} AND n."readAt" IS NULL AND ${notificationScope(actorId)}
      `),
    ]);
    return { requests, messages: unread?.count ?? 0 };
  }

  async markRead(actorId: string, notificationId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM inbox_notifications WHERE id = ${notificationId} FOR UPDATE
      `);
      const [notification] = await tx.$queryRaw<InboxRow[]>(Prisma.sql`
        SELECT n.id, n."resourceType", n."resourceId", n."messageCode", n."readAt", n."createdAt"
        FROM inbox_notifications n
        WHERE n.id = ${notificationId} AND n."recipientId" = ${actorId}
          AND ${notificationScope(actorId)}
        LIMIT 1
      `);
      if (!notification) throw new NotFoundException('Inbox notification not found.');
      if (notification.readAt) return inboxDto(notification);
      const readAt = new Date();
      const updated = await tx.inboxNotification.update({
        where: { id: notificationId },
        data: { readAt },
      });
      await this.audit.appendAudit(
        {
          actorId,
          action: 'INBOX_NOTIFICATION_READ',
          entityType: 'InboxNotification',
          entityId: notificationId,
          after: { readAt: readAt.toISOString(), resourceType: notification.resourceType },
        },
        tx,
      );
      return inboxDto(updated);
    });
  }
}
