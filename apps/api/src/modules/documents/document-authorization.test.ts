import { DocumentObjectStorage } from '@cueq/database';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import type { AuditHelper } from '../audit/public.js';
import { DocumentCommandsService } from './document-commands.service.js';
import { DocumentQueryService } from './document-query.service.js';

function fixture() {
  const tx = {
    $queryRaw: vi.fn(async (): Promise<Array<{ id: string }>> => []),
    personnelDocument: { findUniqueOrThrow: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    personnelDocumentVersion: { findMany: vi.fn(), findFirst: vi.fn() },
    documentAcknowledgement: { create: vi.fn(), findUnique: vi.fn() },
    documentUpload: { create: vi.fn() },
    auditEntry: { findMany: vi.fn().mockResolvedValue([]) },
    person: { findMany: vi.fn().mockResolvedValue([]) },
    employmentAssignment: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const prisma = {
    ...tx,
    $transaction: vi.fn(async (run: (client: typeof tx) => unknown) => run(tx)),
  } as unknown as PrismaService;
  const audit = { appendAudit: vi.fn(), appendAuditMany: vi.fn() };
  return {
    tx,
    queries: new DocumentQueryService(prisma, audit as unknown as AuditHelper),
    commands: new DocumentCommandsService(prisma, audit as unknown as AuditHelper),
    audit,
  };
}

describe('document authorization before metadata, objects and acknowledgements', () => {
  it('does not query restricted metadata or versions', async () => {
    const { tx, queries } = fixture();
    await expect(queries.detail('actor', 'restricted')).rejects.toMatchObject({ status: 403 });
    await expect(queries.versions('actor', 'restricted', {})).rejects.toMatchObject({
      status: 403,
    });
    expect(tx.personnelDocument.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(tx.personnelDocumentVersion.findMany).not.toHaveBeenCalled();
  });

  it('records who looked at the documents of somebody else, not at their own', async () => {
    const { tx, queries, audit } = fixture();
    tx.$queryRaw.mockResolvedValue([{ id: 'document-1' }]);
    tx.personnelDocument.findUniqueOrThrow.mockResolvedValue({ personId: 'subject', versions: [] });
    tx.personnelDocumentVersion.findMany.mockResolvedValue([]);
    const read = [
      expect.objectContaining({
        actorId: 'actor',
        action: 'PERSONNEL_RECORD_READ',
        entityId: 'subject',
        after: { part: 'documents' },
      }),
    ];
    await queries.detail('actor', 'document-1');
    await queries.versions('actor', 'document-1', {});
    expect(audit.appendAuditMany.mock.calls).toEqual([[read], [read]]);
    await queries.detail('subject', 'document-1');
    expect(audit.appendAuditMany).toHaveBeenCalledTimes(2);
  });
  it('does not inspect objects, create acknowledgements or write audit effects without access', async () => {
    const { tx, commands, audit } = fixture();
    await expect(commands.download('actor', 'restricted', 'version')).rejects.toMatchObject({
      status: 403,
    });
    await expect(commands.acknowledge('actor', 'restricted', 'version')).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      commands.upload('actor', 'restricted', 0, Buffer.from('%PDF-1.7'), 'application/pdf'),
    ).rejects.toMatchObject({ status: 403 });
    expect(tx.personnelDocumentVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.documentAcknowledgement.create).not.toHaveBeenCalled();
    expect(audit.appendAudit).not.toHaveBeenCalled();
  });

  it('rejects invalid bytes before creating a durable upload intent', async () => {
    const { tx, commands } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ id: 'document-1' }]);
    vi.stubEnv('DOCUMENT_STORAGE_ROOT', '/private/tmp/cueq-document-test');
    vi.stubEnv('DOCUMENT_ACTIVE_KEY_ID', 'test-key');
    vi.stubEnv(
      'DOCUMENT_ENCRYPTION_KEYS',
      JSON.stringify({ 'test-key': Buffer.alloc(32).toString('base64') }),
    );

    await expect(
      commands.upload('actor', 'document-1', 0, Buffer.from('not-a-pdf'), 'application/pdf'),
    ).rejects.toMatchObject({ status: 400 });

    expect(tx.documentUpload.create).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  function configureStorage() {
    vi.stubEnv('DOCUMENT_STORAGE_ROOT', '/private/tmp/cueq-document-test');
    vi.stubEnv('DOCUMENT_ACTIVE_KEY_ID', 'test-key');
    vi.stubEnv(
      'DOCUMENT_ENCRYPTION_KEYS',
      JSON.stringify({ 'test-key': Buffer.alloc(32).toString('base64') }),
    );
  }

  it.each([
    ['DOCUMENT_CHECKSUM_MISMATCH', true],
    ['DOCUMENT_TAG_MISMATCH', true],
    ['DOCUMENT_DECRYPTION_KEY_MISSING', false],
  ])('logs a failed read (%s) and audits integrity failures', async (code, integrity) => {
    const { tx, commands, audit } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ id: 'document-1' }]);
    tx.personnelDocumentVersion.findFirst.mockResolvedValue({ id: 'version-1' });
    configureStorage();
    const read = vi
      .spyOn(DocumentObjectStorage.prototype, 'read')
      .mockRejectedValue(new Error(code));
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    await expect(commands.download('actor', 'document-1', 'version-1')).rejects.toMatchObject({
      status: 503,
    });

    expect(logged).toHaveBeenCalledWith(
      `Document document-1 version version-1 could not be read: ${code}`,
    );
    expect(audit.appendAudit.mock.calls).toEqual(
      integrity
        ? [
            [
              {
                actorId: 'actor',
                action: 'DOCUMENT_INTEGRITY_FAILED',
                entityType: 'PersonnelDocumentVersion',
                entityId: 'version-1',
                after: { documentId: 'document-1', code },
              },
            ],
          ]
        : [],
    );
    read.mockRestore();
    logged.mockRestore();
    vi.unstubAllEnvs();
  });

  it('answers an appointment without terms with its own conflict', async () => {
    const { tx, commands } = fixture();
    tx.$queryRaw.mockResolvedValueOnce([{ organizationUnitId: null }] as never);
    await expect(
      commands.create('actor', {
        personId: 'cperson00000000000000001',
        assignmentId: 'cassignment0000000000001',
        title: 'Contract',
        expiresAt: null,
        retainUntil: null,
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'ASSIGNMENT_WITHOUT_TERMS' } });
    expect(tx.personnelDocument.create).not.toHaveBeenCalled();
  });

  it('shows the acknowledgement of the person concerned to those who manage the document', async () => {
    const { tx, queries } = fixture();
    const version = {
      id: 'version-1',
      createdAt: new Date(),
      acknowledgements: [{ actorId: 'subject', acknowledgedAt: new Date('2026-01-02T00:00:00Z') }],
    };
    tx.$queryRaw.mockResolvedValue([{ id: 'document-1' }]);
    tx.personnelDocument.findUniqueOrThrow.mockResolvedValue({ personId: 'subject' });
    tx.personnelDocumentVersion.findMany.mockResolvedValue([version]);

    const managed = await queries.versions('hr', 'document-1', {});
    expect(managed.items[0]).toMatchObject({
      acknowledgedAt: null,
      subjectAcknowledgedAt: '2026-01-02T00:00:00.000Z',
    });

    // Read access alone does not reveal it.
    tx.$queryRaw.mockReset();
    tx.$queryRaw.mockResolvedValueOnce([{ id: 'document-1' }]).mockResolvedValueOnce([]);
    tx.personnelDocumentVersion.findMany.mockResolvedValue([{ ...version, acknowledgements: [] }]);
    const readOnly = await queries.versions('lead', 'document-1', {});
    expect(readOnly.items[0]).not.toHaveProperty('subjectAcknowledgedAt');
  });

  it('refuses changes to a withdrawn document and corrections of a stale one', async () => {
    const { tx, commands, audit } = fixture();
    // One row answers both the scope check and the person lock.
    tx.$queryRaw.mockResolvedValue([{ id: 'document-1', acquired: true }] as never);
    tx.personnelDocument.findUniqueOrThrow.mockResolvedValue({
      personId: 'subject',
      withdrawnAt: new Date(),
    });
    tx.personnelDocument.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      commands.withdraw('hr', 'document-1', { reason: 'Wrong person' }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DOCUMENT_WITHDRAWN' } });
    await expect(commands.acknowledge('subject', 'document-1', 'version-1')).rejects.toMatchObject({
      response: { code: 'DOCUMENT_WITHDRAWN' },
    });
    await expect(
      commands.correct('hr', 'document-1', {
        title: 'Permit',
        expiresAt: null,
        retainUntil: null,
        expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'DOCUMENT_CHANGED' } });
    await expect(commands.withdraw('hr', 'document-1', { reason: ' ' })).rejects.toMatchObject({
      status: 400,
    });
    expect(audit.appendAudit).not.toHaveBeenCalled();
  });
});
