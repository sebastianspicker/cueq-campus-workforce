/** Narrow write-only audit boundary for platform collaborators. */
import type { Prisma } from '@cueq/database';

export const AUDIT_WRITER_PORT = Symbol('AUDIT_WRITER_PORT');

export interface AuditWriterPort {
  /** Joins the given transaction, or commits on its own without one. */
  appendAudit(
    input: {
      actorId: string;
      action: string;
      entityType: string;
      entityId: string;
      before?: Prisma.JsonValue;
      after?: Prisma.JsonValue;
      reason?: string;
      automatic?: boolean;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<void>;
}
