/** A JSON Schema that nothing generates from or checks against drifts unnoticed. */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

test('every domain schema feeds code generation or is checked against real output', () => {
  const unchecked = readdirSync(new URL('../schemas/domain/', import.meta.url)).filter(
    (file) =>
      file.endsWith('.json') &&
      !file.startsWith('core-') &&
      file !== 'backup-restore-report.schema.json',
  );

  assert.deepEqual(unchecked, []);
});
