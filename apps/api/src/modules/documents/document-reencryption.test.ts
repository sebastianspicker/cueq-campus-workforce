import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DocumentObjectStorage, type DocumentObjectManifest } from '@cueq/database';
import { reencryptDocuments } from './document-reencryption.js';

type Upload = {
  id: string;
  objectKey: string;
  status: string;
  documentId: string;
  actorId: string;
  createdAt: Date;
  settledAt: Date | null;
  cleanupAt: Date | null;
};

/** The object store lives in a fresh mkdtemp directory; only the code under test touches objects. */
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cueq-reencrypt-')));
  const keys = { k1: randomBytes(32).toString('base64'), k2: randomBytes(32).toString('base64') };
  const before = new DocumentObjectStorage({ root, keys, activeKeyId: 'k1' });
  const after = new DocumentObjectStorage({ root, keys, activeKeyId: 'k2' });
  const content = Buffer.from('%PDF-1.7 contract');
  const manifest = await before.write(content, 'application/pdf');
  const versions = [{ id: 'version', documentId: 'document', uploadedById: 'hr', ...manifest }];
  const uploads: Upload[] = [];
  const upload = (data: Partial<Upload>) => {
    const row = {
      id: `upload-${uploads.length}`,
      status: 'PENDING',
      createdAt: new Date(),
      settledAt: null,
      cleanupAt: null,
      ...data,
    } as Upload;
    uploads.push(row);
    return row;
  };
  const byId = (id: string) => uploads.find((u) => u.id === id)!;
  const db = {
    $queryRaw: vi.fn(async () => [{ id: 'locked' }]),
    $transaction: vi.fn(async (run: (tx: unknown) => unknown): Promise<unknown> => run(db)),
    personnelDocumentVersion: {
      findMany: vi.fn(async ({ where }: { where: { id?: { gt: string } } }) =>
        versions
          .filter((v) => v.keyId !== 'k2' && (!where.id || v.id > where.id.gt))
          .map((v) => ({ ...v })),
      ),
      findUnique: vi.fn(async ({ where }: { where: { objectKey: string } }) =>
        versions.find((v) => v.objectKey === where.objectKey),
      ),
      updateMany: vi.fn(async ({ data }: { data: Partial<DocumentObjectManifest> }) => {
        Object.assign(versions[0]!, data);
        return { count: 1 };
      }),
    },
    documentUpload: {
      create: vi.fn(async ({ data }: { data: Partial<Upload> }) => upload(data)),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => ({
        ...byId(where.id),
      })),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Upload> }) =>
        Object.assign(byId(where.id), data),
      ),
      upsert: vi.fn(async ({ create }: { create: Partial<Upload> }) => upload(create)),
    },
  };
  const audit = { appendAudit: vi.fn() };
  const run = (dryRun: boolean) =>
    reencryptDocuments(db as never, after, audit as never, { dryRun });
  return { root, versions, uploads, content, manifest, after, db, audit, run };
}

describe('document re-encryption', () => {
  it('only counts in a dry run', async () => {
    const f = await fixture();
    await expect(f.run(true)).resolves.toMatchObject({ pending: { k1: 1 }, reencrypted: 0 });
    expect(await readdir(f.root)).toEqual([f.manifest.objectKey]);
    expect(f.db.documentUpload.create).not.toHaveBeenCalled();
  });

  it('moves every version to the active key and removes the old object', async () => {
    const f = await fixture();
    await expect(f.run(false)).resolves.toMatchObject({ reencrypted: 1, failed: [] });
    const version = f.versions[0]!;
    expect(version.keyId).toBe('k2');
    await expect(f.after.read(version)).resolves.toEqual(f.content);
    expect(await readdir(f.root)).toEqual([version.objectKey]);
    expect(f.audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DOCUMENT_REENCRYPTED',
        entityId: 'version',
        actorId: 'system:document-reencryption',
        automatic: true,
      }),
      expect.anything(),
    );
  });

  it('keeps the old object when the swap does not commit', async () => {
    const f = await fixture();
    f.db.$transaction.mockRejectedValueOnce(new Error('connection lost'));
    await expect(f.run(false)).resolves.toMatchObject({
      reencrypted: 0,
      failed: [{ versionId: 'version' }],
    });
    expect(f.versions[0]!.objectKey).toBe(f.manifest.objectKey);
    await expect(f.after.read(f.versions[0]!)).resolves.toEqual(f.content);
    // The new object is left to upload recovery, which finds its pending intent.
    expect(f.uploads).toMatchObject([{ status: 'PENDING' }]);
  });
});
