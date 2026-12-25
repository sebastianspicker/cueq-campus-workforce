/** The reset runs against a recording stand-in; no database is opened and nothing is deleted. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resetBaseline } from './reset.mjs';

function recordingPrisma() {
  const deleted: string[] = [];
  const prisma = new Proxy(
    {},
    {
      get: (_target, name) =>
        name === '$executeRawUnsafe'
          ? async () => 0
          : { count: async () => 0, deleteMany: async () => void deleted.push(String(name)) },
    },
  );
  return { prisma, deleted };
}

test('removes default rights before the people who switched them on', async () => {
  const { prisma, deleted } = recordingPrisma();
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://cueq@localhost:5432/cueq_test';
  try {
    await resetBaseline(prisma);
  } finally {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
  assert.ok(deleted.includes('defaultCapability'));
  assert.ok(deleted.indexOf('defaultCapability') < deleted.indexOf('person'));
});
