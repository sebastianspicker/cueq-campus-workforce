/** Guards that every documented database command reads the repository-root environment file. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const { scripts } = JSON.parse(read('packages/database/package.json'));
const COMMANDS = [
  'db:migrate',
  'db:migrate:deploy',
  'db:studio',
  'db:seed:baseline',
  'db:reset:baseline',
  'db:seed:demo',
  'db:reset:demo',
];

test('database commands name the root environment file from the package directory', () => {
  for (const name of COMMANDS) {
    const path = /^node --env-file-if-exists=(\S+) /u.exec(scripts[name])?.[1];
    assert.ok(path, name);
    assert.equal(resolve(root, 'packages/database', path), resolve(root, '.env'), name);
  }
});

test('setup and webhook maintenance read the same file', () => {
  for (const path of ['scripts/setup.sh', 'scripts/migrate-webhook-secrets.sh']) {
    assert.match(read(path), /--env-file-if-exists="\$\{SCRIPT_DIR\}\/\.\.\/\.env"/u, path);
  }
});
