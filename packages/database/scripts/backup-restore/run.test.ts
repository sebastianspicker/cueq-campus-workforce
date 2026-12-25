/** Drill lifecycle against fakes: no database, no Docker, nothing removed. */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createPgTools, parseDatabaseUrl } from './pg-client.mjs';
import { runBackupRestoreVerification } from './run.mjs';
import { snapshot } from './snapshot.mjs';

const sourceUrl = 'postgresql://cueq:pw@db.internal:5432/cueq';

function snapshotOf(checksum: string) {
  return {
    formatVersion: 3,
    tables: { Person: 1, AuditEntry: 1 },
    documentObjects: { count: 0, checksum: 'none' },
    checksum,
  };
}

test('writes landing during the run do not fail it', async () => {
  let writes = 0;
  let dumped = '';
  const output: string[] = [];
  const audited: unknown[] = [];
  class FakePrisma {
    restored: boolean;
    auditEntry = { create: async (entry: unknown) => audited.push(entry) };
    constructor({ datasources }: { datasources: { db: { url: string } } }) {
      this.restored = datasources.db.url.includes('cueq_restore_');
    }
    async $disconnect() {}
  }

  await runBackupRestoreVerification({
    sourceUrl,
    postgresClientImage: 'postgres:16-alpine',
    emitJsonOnly: true,
    PrismaClientClass: FakePrisma,
    execFileSync: () => {},
    execFile: async () => {},
    mkdtemp: async () => tmpdir(),
    rm: async () => {},
    randomUUID: () => 'fixed',
    // Every look at the live source sees one more write than the one before.
    snapshotSource: async (client: FakePrisma, _models: unknown, options: SnapshotOptions) => {
      if (client.restored) return snapshotOf(dumped);
      const seen = `state-${(writes += 1)}`;
      if (options?.whileSnapshotOpen) {
        dumped = seen;
        await options.whileSnapshotOpen('00000003-1');
      }
      return snapshotOf(seen);
    },
    write: (text: string) => output.push(text),
    setExitCode: () => assert.fail('the drill reported a mismatch'),
  });

  assert.equal(JSON.parse(output.join('')).ok, true);
  assert.equal(audited.length, 1);
});

type SnapshotOptions = { whileSnapshotOpen?: (id: string) => Promise<void> } | undefined;

test('the dump reads the snapshot that is hashed, while its transaction is open', async () => {
  const events: string[] = [];
  const prisma = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>, options: unknown) => {
      assert.equal((options as { isolationLevel: string }).isolationLevel, 'RepeatableRead');
      const result = await work({ $queryRaw: async () => [{ id: '00000003-1' }] });
      events.push('commit');
      return result;
    },
  };

  await snapshot(prisma, [], {
    whileSnapshotOpen: async (id: string) => {
      events.push(`dump ${id}`);
    },
  });

  assert.deepEqual(events, ['dump 00000003-1', 'commit']);
});

test('pg_dump is told which snapshot to read', async () => {
  const calls: string[][] = [];
  const { dumpSource } = createPgTools({
    execFileSync: () => assert.fail('pg_dump must not block the open transaction'),
    execFile: async (_command: string, args: string[]) => {
      calls.push(args);
    },
    postgresClientImage: 'postgres:16-alpine',
  });

  await dumpSource(parseDatabaseUrl(sourceUrl), '/tmp/work', '/backup/backup.dump', '00000003-1');

  assert.ok(calls[0]?.includes('--snapshot=00000003-1'));
});
