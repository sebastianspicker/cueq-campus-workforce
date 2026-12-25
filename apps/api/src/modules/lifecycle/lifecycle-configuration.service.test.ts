import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LifecycleConfigurationService } from './lifecycle-configuration.service.js';

const cuid = (n: number) => `c${String(n).padStart(24, '0')}`;
const createdAt = new Date('2026-01-01T00:00:00.000Z');
type Row = Record<string, unknown>;

function template(n: number, version: number, status: string, responsibleId = cuid(50)): Row {
  return {
    id: cuid(n),
    code: 'ONB',
    version,
    title: 'Onboarding',
    kind: 'ONBOARDING',
    status,
    definition: {
      tasks: [
        {
          key: 'keys',
          title: 'Keys',
          description: '',
          responsibleKind: 'GROUP',
          responsibleId,
          dueOffsetDays: 0,
          dependsOn: [],
          blocking: true,
        },
      ],
    },
    activatedAt: null,
    createdAt,
  };
}
const rule = (n: number, templateId: string): Row => ({
  id: cuid(n),
  templateId,
  enabled: true,
  authorizedById: cuid(1),
  lastFailureCode: 'CAPABILITY_REQUIRED',
  lastFailedAt: createdAt,
  triggerDate: null,
  createdAt,
});

let templates: Row[];
let rules: Row[];
let members: Array<{ personId: string }>;
const audit = { appendAudit: vi.fn() };

function service() {
  const byId = (rows: Row[]) =>
    vi.fn(async ({ where }) => rows.find((row) => row['id'] === where.id));
  const update = (rows: Row[]) =>
    vi.fn(async ({ where, data }) =>
      Object.assign(rows.find((row) => row['id'] === where.id) as Row, data),
    );
  const group = async () => ({ id: cuid(50), name: 'IT', createdAt, members: [...members] });
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    lifecycleTemplate: {
      findUnique: byId(templates),
      update: update(templates),
      findMany: vi.fn(async ({ where }) =>
        templates.filter(
          (row) =>
            row['code'] === where.code &&
            row['status'] === where.status &&
            (row['version'] as number) < where.version.lt,
        ),
      ),
    },
    lifecycleAutomationRule: {
      findUnique: byId(rules),
      update: update(rules),
      findMany: vi.fn(async ({ where }) =>
        rules.filter((row) => row['templateId'] === where.templateId && row['enabled']),
      ),
      updateMany: vi.fn(async ({ where, data }) => {
        for (const row of rules) if (where.id.in.includes(row['id'])) Object.assign(row, data);
      }),
    },
    taskGroup: {
      findMany: vi.fn(async ({ where }) =>
        where.id.in.includes(cuid(50)) ? [{ id: cuid(50) }] : [],
      ),
      findUnique: vi.fn(group),
      findUniqueOrThrow: vi.fn(group),
    },
    taskGroupMember: {
      deleteMany: vi.fn(async ({ where }) => {
        members = members.filter((member) => !where.personId.in.includes(member.personId));
      }),
      createMany: vi.fn(async ({ data }) => {
        members.push(...data);
      }),
    },
    person: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn(async ({ where }) => where.id.in.length),
    },
  };
  return new LifecycleConfigurationService(
    { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) } as never,
    { assert: vi.fn() } as never,
    audit as never,
  );
}

beforeEach(() => {
  audit.appendAudit.mockClear();
  templates = [template(10, 1, 'ACTIVE'), template(11, 2, 'DRAFT')];
  rules = [rule(20, cuid(10))];
  members = [{ personId: cuid(30) }];
});

describe('template versions', () => {
  it('leaves the older version and its rules alone unless asked', async () => {
    await service().activateTemplate(cuid(2), cuid(11), undefined);
    expect(templates.map((row) => row['status'])).toEqual(['ACTIVE', 'ACTIVE']);
    expect(rules[0]).toMatchObject({ enabled: true });

    // The choice can be made later, when the new version is already active.
    await service().activateTemplate(cuid(2), cuid(11), { retireOlderVersions: true });
    expect(templates.map((row) => row['status'])).toEqual(['RETIRED', 'ACTIVE']);
    expect(rules[0]).toMatchObject({ enabled: false });
    expect(audit.appendAudit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'LIFECYCLE_TEMPLATE_RETIRED',
        after: { status: 'RETIRED', disabledRuleIds: [cuid(20)] },
      }),
      expect.anything(),
    );
  });

  it('refuses to activate a template whose group does not exist', async () => {
    templates = [template(12, 1, 'DRAFT', cuid(99))];
    await expect(service().activateTemplate(cuid(2), cuid(12), {})).rejects.toThrow('keys');
    expect(templates[0]).toMatchObject({ status: 'DRAFT' });
  });

  it('retires a template with its rules and keeps rules from being switched on again', async () => {
    await expect(service().retireTemplate(cuid(2), cuid(10))).resolves.toMatchObject({
      status: 'RETIRED',
    });
    expect(rules[0]).toMatchObject({ enabled: false });
    await expect(
      service().updateAutomation(cuid(2), cuid(20), { enabled: true }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe('automation rules', () => {
  it('can be switched off, and on again with the rights of the current actor', async () => {
    await expect(
      service().updateAutomation(cuid(2), cuid(20), { enabled: false }),
    ).resolves.toMatchObject({ enabled: false, authorizedById: cuid(1) });
    await expect(
      service().updateAutomation(cuid(2), cuid(20), { enabled: true }),
    ).resolves.toMatchObject({
      enabled: true,
      authorizedById: cuid(2),
      lastFailureCode: null,
      lastFailedAt: null,
    });
  });
});

describe('task group members', () => {
  it('replaces a member and records both', async () => {
    await expect(
      service().updateGroupMembers(cuid(2), cuid(50), {
        addPersonIds: [cuid(31)],
        removePersonIds: [cuid(30)],
      }),
    ).resolves.toMatchObject({ personIds: [cuid(31)] });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        after: { added: [cuid(31)], removed: [cuid(30)], memberCount: 1 },
      }),
      expect.anything(),
    );
  });

  it('never leaves a group empty', async () => {
    await expect(
      service().updateGroupMembers(cuid(2), cuid(50), { removePersonIds: [cuid(30)] }),
    ).rejects.toMatchObject({ status: 409 });
    expect(members).toHaveLength(1);
  });
});
