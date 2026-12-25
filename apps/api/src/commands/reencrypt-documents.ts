/** CLI entrypoint that moves stored documents to the active encryption key; dry run by default. */
import { DocumentObjectStorage, prisma } from '@cueq/database';
import { AuditHelper } from '../modules/audit/public.js';
import { documentFailureCode, reencryptDocuments } from '../modules/documents/public.js';
import { parseWebhookSecretMigrationMode } from './webhook-secret-migration-args.js';

type Database = Parameters<typeof reencryptDocuments>[0];

async function main(): Promise<void> {
  try {
    const database = prisma as unknown as Database;
    const report = await reencryptDocuments(
      database,
      DocumentObjectStorage.fromEnvironment(),
      new AuditHelper(database),
      // The same confirmation contract as for webhook secrets.
      parseWebhookSecretMigrationMode(process.argv.slice(2)),
    );
    process.stdout.write(`${JSON.stringify(report)}\n`);
    if (report.failed.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `Document re-encryption failed: ${documentFailureCode(error)}. Use no argument for a dry run, or --apply --maintenance-window-confirmed.\n`,
    );
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
