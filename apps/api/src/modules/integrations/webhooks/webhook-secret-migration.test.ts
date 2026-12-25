import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decryptWebhookSigningSecret,
  encryptWebhookSigningSecret,
} from './webhook-secret-envelope.js';
import {
  runWebhookSecretMigration,
  webhookSecretMigrationFailure,
  type WebhookSecretMigrationDatabase,
} from './webhook-secret-migration.js';

const currentKey = Buffer.alloc(32, 1).toString('base64');
const previousKey = Buffer.alloc(32, 2).toString('base64');
const legacySecret = 'ab'.repeat(32);

beforeEach(() => {
  vi.stubEnv('WEBHOOK_SECRET_ENCRYPTION_KEY', currentKey);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function database(secrets: Record<string, string>, concurrentChange = false) {
  const rows = Object.entries(secrets).map(([id, secretRef]) => ({
    id,
    secretRef,
    isActive: true,
  }));
  const audits: unknown[] = [];
  const transaction = {
    webhookEndpoint: {
      findMany: async () => rows.map((row) => ({ ...row })),
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; secretRef: string };
        data: { secretRef: string };
      }) => {
        const row = rows.find(
          ({ id, secretRef }) => id === where.id && secretRef === where.secretRef,
        );
        if (!row || concurrentChange) return { count: 0 };
        row.secretRef = data.secretRef;
        return { count: 1 };
      },
    },
    auditEntry: { create: async (entry: unknown) => audits.push(entry) },
  };
  const client = {
    $transaction: (run: (tx: typeof transaction) => unknown) => run(transaction),
  } as unknown as WebhookSecretMigrationDatabase;
  return { rows, audits, client };
}

const withPreviousKey = (id: string) =>
  encryptWebhookSigningSecret('rotated', id, { WEBHOOK_SECRET_ENCRYPTION_KEY: previousKey });

describe('webhook secret migration', () => {
  it('only reports in a dry run', async () => {
    const { rows, audits, client } = database({ a: legacySecret });
    await expect(runWebhookSecretMigration(client, { dryRun: true })).resolves.toMatchObject({
      total: 1,
      legacyPlaintext: 1,
      migrated: 0,
    });
    expect(rows[0]?.secretRef).toBe(legacySecret);
    expect(audits).toEqual([]);
  });

  it('encrypts legacy secrets and re-encrypts those of the previous key', async () => {
    const { rows, audits, client } = database({
      a: legacySecret,
      b: withPreviousKey('b'),
      c: encryptWebhookSigningSecret('current', 'c'),
    });
    await expect(
      runWebhookSecretMigration(client, { dryRun: false, previousEncryptionKey: previousKey }),
    ).resolves.toMatchObject({ alreadyEncrypted: 1, previousKeyEncrypted: 1, migrated: 2 });
    expect(rows.map(({ id, secretRef }) => decryptWebhookSigningSecret(secretRef, id))).toEqual([
      legacySecret,
      'rotated',
      'current',
    ]);
    expect(audits).toHaveLength(1);
  });

  it('stops on a concurrent change or an unusable reference and says why', async () => {
    const reason = (secrets: Record<string, string>, concurrentChange = false) =>
      runWebhookSecretMigration(database(secrets, concurrentChange).client, {
        dryRun: false,
      }).then(() => 'no failure', webhookSecretMigrationFailure);

    await expect(reason({ a: legacySecret }, true)).resolves.toMatch(/endpoint state changed/u);
    await expect(reason({ a: 'plain text' })).resolves.toMatch(/stored references are invalid/u);
    await expect(reason({ b: withPreviousKey('b') })).resolves.toBe(
      'Webhook secret migration failed (WebhookSecretEnvelopeError).',
    );
  });

  it('names other errors by class only', () => {
    expect(webhookSecretMigrationFailure(new TypeError('postgres://user:password@host'))).toBe(
      'Webhook secret migration failed (TypeError).',
    );
  });
});
