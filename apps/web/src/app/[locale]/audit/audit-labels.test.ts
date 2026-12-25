/** Every action and object in the audit log has a name in both languages. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import de from '../../../messages/de.json';
import en from '../../../messages/en.json';

const REPOSITORY = join(__dirname, '../../../../../..');
const SOURCES = ['apps/api/src', 'packages/database/prisma', 'packages/database/scripts'];

/** Built from parts or returned by a function, so the search below cannot see them. */
const COMPOSED = [
  'ABSENCE_APPROVED',
  'ABSENCE_REJECTED',
  'HR_MASTER_PERSON_CREATED',
  'HR_MASTER_PERSON_UPDATED',
  'LIFECYCLE_TASK_DONE',
  'LIFECYCLE_TASK_REOPENED',
];
/** Steps of a closing month, a correction or a task's own history, not audit actions. */
const NOT_LOGGED = [
  'ADVANCE_TO_REVIEW',
  'POST_CLOSE_CORRECTION',
  'REMOVE_DAYS',
  'TASK_DONE',
  'TASK_REOPENED',
];

const source = SOURCES.flatMap((folder) =>
  readdirSync(join(REPOSITORY, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|mjs)$/.test(file) && !/test|node_modules/.test(file))
    .map((file) => readFileSync(join(REPOSITORY, folder, file), 'utf8')),
).join('\n');

/** The quoted codes of every `action: …` or `auditAction = …`, also both sides of a condition. */
function written() {
  const codes = [...source.matchAll(/\b(?:action|auditAction)\s*[:=]([^;,{}]*)[;,\n]\s*/g)]
    .flatMap((match) => match[1]!.match(/'[A-Z]+(?:_[A-Z]+)+'/g) ?? [])
    .map((code) => code.slice(1, -1));
  return [...new Set([...codes, ...COMPOSED])].filter((code) => !NOT_LOGGED.includes(code));
}

const objects = () => [
  ...new Set([...source.matchAll(/entityType: '([A-Za-z]+)'/g)].map((match) => match[1]!)),
];

it.each([
  ['German', de],
  ['English', en],
])('names every action and object in %s', (_language, messages) => {
  const { actions, objects: named } = messages.pages.audit as unknown as Record<string, object>;
  expect(written().length).toBeGreaterThan(100);
  expect(written().filter((code) => !(code in (actions ?? {})))).toEqual([]);
  expect(objects().filter((type) => !(type in named!))).toEqual([]);
});
