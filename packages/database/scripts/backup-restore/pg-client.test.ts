/** TLS settings of DATABASE_URL must reach the PostgreSQL client tools; Docker is faked. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPgTools, parseDatabaseUrl } from './pg-client.mjs';

/** The docker arguments psql would be started with for this URL. */
function dockerArguments(query: string): string[] {
  let seen: string[] = [];
  const { runPsql } = createPgTools({
    execFileSync: (_command: string, args: string[]) => {
      seen = args;
    },
    execFile: async () => {},
    postgresClientImage: 'postgres:16-alpine',
  });
  const connection = parseDatabaseUrl(`postgresql://cueq:pw@db.internal/cueq?${query}`);
  runPsql(connection, 'cueq', 'SELECT 1', '/tmp/work');
  return seen;
}

test('forwards libpq verification and mounts the certificate read-only', () => {
  const args = dockerArguments('sslmode=verify-full&sslrootcert=/etc/pki/ca.pem');
  assert.ok(args.includes('PGSSLMODE=verify-full'));
  assert.ok(args.includes('PGSSLROOTCERT=/tls/sslrootcert'));
  assert.ok(args.includes('type=bind,source=/etc/pki/ca.pem,target=/tls/sslrootcert,readonly'));
});

test('forwards a client certificate and key', () => {
  const args = dockerArguments('sslmode=require&sslcert=/c/client.crt&sslkey=/c/client.key');
  assert.ok(args.includes('PGSSLCERT=/tls/sslcert'));
  assert.ok(args.includes('PGSSLKEY=/tls/sslkey'));
});

test('reads the Prisma spelling of a verified connection', () => {
  const args = dockerArguments('sslmode=require&sslaccept=strict&sslcert=/etc/pki/ca.pem');
  assert.ok(args.includes('PGSSLMODE=verify-full'));
  assert.ok(args.includes('PGSSLROOTCERT=/tls/sslrootcert'));
  assert.ok(!args.some((arg) => arg.startsWith('PGSSLCERT=')));
});

test('falls back to the system certificates for a strict connection without a file', () => {
  assert.ok(dockerArguments('sslaccept=strict').includes('PGSSLROOTCERT=system'));
});

test('leaves a URL without TLS settings as it was', () => {
  assert.ok(!dockerArguments('schema=public').some((arg) => arg.startsWith('PGSSL')));
});

test('refuses settings it cannot honour', () => {
  for (const query of [
    'sslidentity=/c/client.p12',
    'sslpassword=secret',
    'sslcrl=/c/revoked.pem',
    'sslmode=no-verify',
    'sslaccept=whatever',
    'sslrootcert=certs/ca.pem',
    'sslrootcert=/c/a,target=/etc',
  ]) {
    assert.throws(() => dockerArguments(query), /Cannot honour/u, query);
  }
});
