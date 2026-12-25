/** Guards turbo.json against silent cache replays and filtered development settings. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const turbo = JSON.parse(read('turbo.json'));

test('every global dependency exists, so editing it invalidates the cache', () => {
  for (const path of turbo.globalDependencies) assert.ok(existsSync(new URL(path, root)), path);
  for (const config of ['tsconfig.json', 'tsconfig.node.json']) {
    assert.ok(turbo.globalDependencies.includes(config), config);
  }
});

test('gitignored __tests__ directories are part of the task inputs', () => {
  for (const task of ['lint', 'typecheck', 'test', 'test:coverage']) {
    assert.ok(turbo.tasks[task].inputs?.includes('src/**/__tests__/**'), task);
  }
});
