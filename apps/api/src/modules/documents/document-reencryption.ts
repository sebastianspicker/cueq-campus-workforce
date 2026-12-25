/**
 * Moves stored versions to the active key so that an older key can be retired. Each old object
 * is handed to upload recovery, which removes it only once no version refers to it.
 */
import { randomUUID } from 'node:crypto';
import type { DocumentObjectManifest, DocumentObjectStorage, Prisma } from '@cueq/database';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import { documentFailureCode } from './document-failure.js';
import { DocumentRecoveryService } from './document-recovery.service.js';

type Version = Prisma.PersonnelDocumentVersionGetPayload<object>;

export async function reencryptDocuments(
  prisma: PrismaService,
  objects: DocumentObjectStorage,
  audit: AuditHelper,
  { dryRun }: { dryRun: boolean },
) {
  const recovery = new DocumentRecoveryService(prisma);
  const report = {
    dryRun,
    activeKeyId: objects.activeKeyId,
    /** Versions found under another key, by key id. */
    pending: {} as Record<string, number>,
    reencrypted: 0,
    failed: [] as Array<{ versionId: string; code: string }>,
    /** Old objects that upload recovery in the API still has to remove. */
    removalPending: 0,
  };

  /** Returns the upload row under which recovery removes the old object. */
  async function move(version: Version) {
    const content = await objects.read(version as DocumentObjectManifest);
    // The durable intent lets recovery remove the new object if this run stops before the swap.
    const intent = await prisma.documentUpload.create({
      data: {
        documentId: version.documentId,
        actorId: version.uploadedById,
        objectKey: randomUUID() + '.enc',
      },
    });
    const next = await objects.write(content, version.mimeType, intent.objectKey);
    // The old object goes only after the new one has been read back.
    await objects.read(next);
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM document_uploads WHERE id = ${intent.id} FOR UPDATE`;
      const { status } = await tx.documentUpload.findUniqueOrThrow({ where: { id: intent.id } });
      const swapped =
        status === 'PENDING' &&
        (
          await tx.personnelDocumentVersion.updateMany({
            where: { id: version.id, objectKey: version.objectKey },
            data: {
              objectKey: next.objectKey,
              keyId: next.keyId,
              encryptedChecksum: next.encryptedChecksum,
            },
          })
        ).count === 1;
      if (!swapped) throw new Error('DOCUMENT_CHANGED_DURING_REENCRYPTION');
      await tx.documentUpload.update({
        where: { id: intent.id },
        data: { status: 'COMMITTED', settledAt: new Date() },
      });
      const retired = { status: 'FAILED', settledAt: new Date(), cleanupAt: null };
      const old = await tx.documentUpload.upsert({
        where: { objectKey: version.objectKey },
        create: {
          documentId: version.documentId,
          actorId: version.uploadedById,
          objectKey: version.objectKey,
          ...retired,
        },
        update: retired,
      });
      await audit.appendAudit(
        {
          actorId: 'system:document-reencryption',
          automatic: true,
          action: 'DOCUMENT_REENCRYPTED',
          entityType: 'PersonnelDocumentVersion',
          entityId: version.id,
          after: { documentId: version.documentId, fromKeyId: version.keyId, toKeyId: next.keyId },
        },
        tx,
      );
      return old.id;
    });
  }

  let cursor: string | undefined;
  for (;;) {
    const versions = await prisma.personnelDocumentVersion.findMany({
      where: { keyId: { not: objects.activeKeyId }, ...(cursor ? { id: { gt: cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: 100,
    });
    for (const version of versions) {
      report.pending[version.keyId] = (report.pending[version.keyId] ?? 0) + 1;
      if (dryRun) continue;
      let oldUploadId: string;
      try {
        oldUploadId = await move(version);
      } catch (error) {
        report.failed.push({ versionId: version.id, code: documentFailureCode(error) });
        continue;
      }
      report.reencrypted += 1;
      try {
        await recovery.recoverOne(oldUploadId, objects);
      } catch {
        report.removalPending += 1;
      }
    }
    if (versions.length < 100) return report;
    cursor = versions.at(-1)?.id;
  }
}
