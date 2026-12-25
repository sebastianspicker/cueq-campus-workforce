import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { collection, expectReadable, renderScreen } from '../../../shared/testing/render-screen';
import { casesByPerson } from './cases';
import LifecyclePage from './page';
import { ruleBody, emptyRule } from './rule-draft';
import { startOnce } from './start-key';
import { draftOf, isSaved, templateBody } from './template-draft';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const session = vi.hoisted(() => ({ capabilities: [] as string[] }));
const api = vi.hoisted(() => ({ templatesClosed: false, paths: [] as string[] }));
const template = {
  id: id(1),
  code: 'IT',
  version: 1,
  title: 'Eintritt IT',
  kind: 'ONBOARDING' as const,
  status: 'DRAFT' as const,
  definition: {
    tasks: [
      {
        key: 'task-1',
        title: 'Konto anlegen',
        description: '',
        responsibleKind: 'PERSON' as const,
        responsibleId: id(2),
        dueOffsetDays: -3,
        dependsOn: [],
        blocking: true,
      },
    ],
  },
  responsibleNames: { [id(2)]: 'Ada Byron' },
  activatedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};
vi.mock('../../../components/AppWorkspace', () => ({
  useSessionContext: () => ({ profile: session }),
}));
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeCollection: (path: string) => {
    api.paths.push(path);
    if (path === '/v1/lifecycle/templates')
      return api.templatesClosed
        ? { ...collection([]), phase: 'restricted', data: null }
        : collection([template]);
    if (path === '/v1/lifecycle/instances?status=ACTIVE')
      return collection([
        {
          id: id(3),
          status: 'ACTIVE',
          baseDate: '2026-03-09',
          personName: 'Grace Hopper',
          tasksDone: 1,
          tasksTotal: 4,
          snapshot: { template: { title: 'Eintritt IT' } },
        },
      ]);
    return collection([]);
  },
  useNativeMutation: () => ({ loading: false, error: null, message: null }),
}));

beforeEach(() => {
  session.capabilities = [];
  api.templatesClosed = false;
  api.paths.length = 0;
});

it('shows forms only to somebody who manages checklists, and names instead of ids', () => {
  expect(renderScreen(createElement(LifecyclePage))).not.toContain('<form');
  session.capabilities = ['lifecycle.manage'];
  const markup = renderScreen(createElement(LifecyclePage));
  expectReadable(markup);
  expect(markup).toContain('Grace Hopper');
  expect(markup).toContain('1 von 4 erledigt');
  expect(markup).toContain('Konto anlegen: Ada Byron');
});

it('loads the running checklists only', () => {
  session.capabilities = ['lifecycle.manage'];
  renderScreen(createElement(LifecyclePage));
  expect(api.paths.filter((path) => path.startsWith('/v1/lifecycle/instances'))).toEqual([
    '/v1/lifecycle/instances?status=ACTIVE',
  ]);
});

it('hides what needs the right for everybody, and says who can choose a template', () => {
  session.capabilities = ['lifecycle.manage'];
  api.templatesClosed = true;
  const markup = renderScreen(createElement(LifecyclePage));
  expect(markup).toContain('für die ganze Universität verwaltet');
  for (const hidden of ['Vorlagen', 'Regeln für den automatischen Start', 'Zuständige Gruppen'])
    expect(markup).not.toContain(`<h2>${hidden}</h2>`);
  expect(markup).not.toContain('Legen Sie unten');
});

it('offers activation only for what is saved', () => {
  const draft = draftOf(template);
  expect(isSaved(draft, template)).toBe(true);
  expect(isSaved({ ...draft, title: 'Neu' }, template)).toBe(false);
  expect(isSaved({ ...draft, title: '' }, template)).toBe(false);
  expect(templateBody(draftOf())).toBeNull();
});

it('keeps the checklists of a person together', () => {
  const entry = (personName: string, status: 'ACTIVE' | 'COMPLETE') =>
    ({ personName, status, baseDate: '2026-01-01' }) as never;
  const list = [entry('Zuse', 'ACTIVE'), entry('Ada', 'COMPLETE'), entry('Byron', 'ACTIVE')];
  expect(casesByPerson(list).map((item) => item.personName)).toEqual(['Ada', 'Byron', 'Zuse']);
});

it('sends the date and the gap only where they apply', () => {
  const rule = { ...emptyRule, trigger: 'APPOINTMENT_END' as const, triggerDate: '2026-01-01' };
  expect(ruleBody({ ...rule, offsetDays: '-14', maxGapDays: '' })).toMatchObject({
    triggerDate: null,
    offsetDays: -14,
    conditions: { scope: 'PERSON' },
  });
  expect(ruleBody({ ...rule, scope: 'APPOINTMENT', maxGapDays: '5' }).conditions).toEqual({
    scope: 'APPOINTMENT',
  });
});

it('asks for no scope and no gap on a fixed day', () => {
  const rule = { ...emptyRule, trigger: 'DATE' as const, triggerDate: '2026-01-01' };
  expect(ruleBody({ ...rule, offsetDays: '0', maxGapDays: '5' }).conditions).toEqual({});
});

it('starts a cancelled checklist again, and then finds the one that runs', async () => {
  const states = new Map([['manual:2026-03-09', 'CANCELLED']]);
  const send = vi.fn(async (key: string) => {
    if (!states.has(key)) states.set(key, 'ACTIVE');
    return { status: states.get(key)! };
  });
  await startOnce(send, '2026-03-09');
  await startOnce(send, '2026-03-09');
  expect([...states.values()]).toEqual(['CANCELLED', 'ACTIVE']);
});
