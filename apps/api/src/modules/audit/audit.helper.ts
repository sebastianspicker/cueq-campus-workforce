/** Provides transaction-coupled immutable audit-entry persistence. */
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@cueq/database';
import { buildAuditEntry } from '@cueq/domain';
import type { AuditWriterPort } from '../../application/ports/audit-writer.port.js';
import { PrismaService } from '../../persistence/prisma.service.js';

type AuditWriteClient = Pick<PrismaService, 'auditEntry'>;

type AuditInput = {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: Prisma.JsonValue;
  after?: Prisma.JsonValue;
  reason?: string;
  /** Set for what a job does on its own; `actorId` then need not name a person. */
  automatic?: boolean;
};

function auditData(input: AuditInput) {
  const draft = buildAuditEntry({
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.before,
    after: input.after,
    reason: input.reason,
  });
  return {
    id: draft.id,
    timestamp: new Date(draft.timestamp),
    actorId: draft.actorId,
    action: draft.action,
    entityType: draft.entityType,
    entityId: draft.entityId,
    // Prisma refuses a bare null for a JSON column; an absent side is left out.
    before: (draft.before ?? undefined) as Prisma.InputJsonValue | undefined,
    after: (draft.after ?? undefined) as Prisma.InputJsonValue | undefined,
    reason: draft.reason ?? undefined,
    automatic: input.automatic,
  };
}

/**
 * Appends immutable audit entries through the current transaction when supplied.
 * Callers use it alongside the business write so the record and its evidence commit or roll back together.
 */
@Injectable()
export class AuditHelper implements AuditWriterPort {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async appendAudit(input: AuditInput, db: AuditWriteClient = this.prisma) {
    await db.auditEntry.create({ data: auditData(input) });
  }

  /** One insert per 500 entries, so that a batch over hundreds of people stays a few statements. */
  async appendAuditMany(inputs: AuditInput[], db: AuditWriteClient = this.prisma) {
    for (let offset = 0; offset < inputs.length; offset += 500)
      await db.auditEntry.createMany({ data: inputs.slice(offset, offset + 500).map(auditData) });
  }
}
