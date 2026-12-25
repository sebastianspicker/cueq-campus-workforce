/** Configurable expiry reminders create only generic, authorization-filtered in-app notifications. */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../../persistence/prisma.service.js';
import {
  INBOX_NOTIFICATIONS_PORT,
  type InboxNotificationsPort,
} from '../../application/ports/inbox-notifications.port.js';
import { hasDocumentScope } from './document-scope.js';

@Injectable()
export class DocumentRemindersService implements OnModuleInit {
  private running = false;
  private readonly logger = new Logger(DocumentRemindersService.name);
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(INBOX_NOTIFICATIONS_PORT) private readonly notifications: InboxNotificationsPort,
  ) {}
  onModuleInit() {
    void this.poll();
  }

  @Interval(3_600_000)
  async poll() {
    if (this.running || !process.env.DOCUMENT_STORAGE_ROOT) return;
    const days = Number(process.env.DOCUMENT_REMINDER_DAYS ?? 7);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      this.logger.warn('DOCUMENT_REMINDER_DAYS must be an integer from 1 to 365.');
      return;
    }
    this.running = true;
    try {
      let cursor: string | undefined;
      const through = new Date(Date.now() + days * 86_400_000);
      // Documents expired for over a week are not re-read forever; a reminder may still follow shortly after expiry.
      const since = new Date(Date.now() - 7 * 86_400_000);
      for (;;) {
        const rows = await this.prisma.personnelDocument.findMany({
          where: {
            expiresAt: { gte: since, lte: through },
            versions: { some: {} },
            withdrawnAt: null,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: 100,
          select: { id: true, personId: true, createdById: true, expiresAt: true },
        });
        // Each recipient is reminded once; skip already-delivered ones before opening a transaction.
        const keyOf = (row: { id: string; expiresAt: Date | null }) =>
          `document-expiry:${row.id}:${row.expiresAt?.toISOString()}`;
        const delivered = new Set(
          (
            await this.prisma.inboxNotification.findMany({
              where: {
                recipientId: { in: rows.flatMap((row) => [row.personId, row.createdById]) },
                dedupeKey: { in: rows.map(keyOf) },
              },
              select: { recipientId: true, dedupeKey: true },
            })
          ).map((notification) => `${notification.recipientId}|${notification.dedupeKey}`),
        );
        for (const row of rows) {
          if ([row.personId, row.createdById].every((id) => delivered.has(`${id}|${keyOf(row)}`)))
            continue;
          await this.prisma.$transaction(async (tx) => {
            const document = await tx.personnelDocument.findUnique({ where: { id: row.id } });
            if (!document?.expiresAt || document.expiresAt > through || document.withdrawnAt)
              return;
            const version = await tx.personnelDocumentVersion.findFirst({
              where: { documentId: document.id },
              select: { id: true },
            });
            if (!version) return;
            // Whoever filed it has to act on the expiry, as long as they still manage it.
            const filerManages = await hasDocumentScope(
              tx,
              document.createdById,
              'documents.manage',
              document.id,
            );
            const recipients = new Set([
              document.personId,
              ...(filerManages ? [document.createdById] : []),
            ]);
            await this.notifications.append(
              tx,
              [...recipients].map((recipientId) => ({
                recipientId,
                resourceType: 'PersonnelDocument' as const,
                resourceId: document.id,
                messageCode: 'DOCUMENT_EXPIRING' as const,
                dedupeKey: keyOf(document),
              })),
            );
          });
        }
        if (rows.length < 100) break;
        cursor = rows.at(-1)?.id;
      }
    } catch {
      this.logger.warn('Document expiry reminders will retry after a database failure.');
    } finally {
      this.running = false;
    }
  }
}
