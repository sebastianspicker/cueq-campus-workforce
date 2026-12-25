/** Pure checks of the destructive-seed guard; no database is opened and nothing is deleted. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertDisposableDatabase, assertSeedableDatabase } from './disposable-database.mjs';

const local = 'postgresql://cueq:pw@localhost:5432/cueq';
const named = { CUEQ_DESTRUCTIVE_SEED_TARGET: 'db.internal/other' };

/** Counts like Prisma's person delegate, so the query itself is part of the test. */
function fakePrisma(emails: string[]) {
  return {
    person: {
      count: async ({ where }: { where: { NOT: { email: { endsWith: string } } } }) =>
        emails.filter((email) => !email.endsWith(where.NOT.email.endsWith)).length,
    },
  };
}

test('allows a local cueq database outside production', () => {
  assert.doesNotThrow(() => assertDisposableDatabase(local, {}));
});

test('refuses production, even when the target is named', () => {
  assert.throws(() => assertDisposableDatabase(local, { NODE_ENV: 'production' }), /production/u);
  assert.throws(() =>
    assertDisposableDatabase('postgresql://u:p@db.internal/other', {
      ...named,
      NODE_ENV: 'production',
    }),
  );
});

test('refuses a database that holds people the seed did not create', async () => {
  const prisma = fakePrisma(['admin@cueq.local', 'erika@uni.example']);
  await assert.rejects(assertSeedableDatabase(prisma, local, {}), /@cueq\.local/u);
});

test('accepts an empty database and one holding only seed people', async () => {
  await assertSeedableDatabase(fakePrisma([]), local, {});
  await assertSeedableDatabase(fakePrisma(['admin@cueq.local']), local, {});
});

test('accepts other people only when the override names this target', async () => {
  const prisma = fakePrisma(['erika@uni.example']);
  await assertSeedableDatabase(prisma, 'postgresql://u:p@db.internal/other', named);
  await assert.rejects(assertSeedableDatabase(prisma, local, named));
});
