/** The published report schema must accept what the backup drill writes. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { createVerificationReport } from '../packages/database/scripts/backup-restore/verify.mjs';

const schema = JSON.parse(
  readFileSync(
    new URL('../schemas/domain/backup-restore-report.schema.json', import.meta.url),
    'utf8',
  ),
);

test('a generated report matches the schema', () => {
  const snapshot = {
    formatVersion: 3,
    tables: { Person: 1, AuditEntry: 1 },
    documentObjects: { count: 0, checksum: 'abc' },
    checksum: 'def',
  };
  const report = createVerificationReport({
    sourceSnapshot: snapshot,
    restoredSnapshot: snapshot,
    connection: { database: 'cueq', schema: 'public' },
    restoreDatabase: 'cueq_restore_1',
  });
  const validate = new Ajv2020.default({ allErrors: true, strict: false }).compile(schema);

  assert.ok(validate(report), JSON.stringify(validate.errors));
});
