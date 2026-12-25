import { describe, expect, it, vi } from 'vitest';
import { lifecycleTaskScope, responsibleWithoutAccess } from './lifecycle-scope.js';

describe('lifecycle task scope', () => {
  it('needs no grant from a responsible person or group member who works here', () => {
    const scope = lifecycleTaskScope('actor-1');

    const [responsible = '', managing = ''] = scope.sql.split('OR EXISTS (SELECT 1 FROM (');
    expect(responsible).toMatch(
      /staff\."employmentEndDate" >=[\s\S]*AND \(t\."responsiblePersonId"/,
    );
    expect(responsible).toContain('task_group_members');
    expect(responsible).toContain('gm."personId"');
    expect(responsible).not.toContain('capability_grants');
    // Everybody else has to manage the checklist.
    expect(managing).toContain('capability_grants');
    expect(scope.values).toContain('lifecycle.manage');
    expect(scope.values).not.toContain('tasks.read');
  });

  it('names the responsible people whom exactly this scope shuts out', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([{ personId: 'person-1' }]);
    await expect(
      responsibleWithoutAccess({ $queryRaw } as never, 'instance-1', false),
    ).resolves.toEqual(['person-1']);
    const [query] = $queryRaw.mock.calls[0] as [{ sql: string; values: unknown[] }];
    expect(query.sql).toContain('staff.id = r."personId"');
    expect(query.sql).toContain('g."granteeId" = r."personId"');
    // Members of a group only for those who manage all checklists.
    expect(query.values).toContain(false);
  });

  it('compares grants with a bound moment, not the database clock', () => {
    const { sql } = lifecycleTaskScope('actor-1');

    expect(sql).not.toMatch(/CURRENT_TIMESTAMP|now\(\)/i);
    expect(sql).toContain(`g."activeFrom" <= (?::timestamptz AT TIME ZONE 'UTC')`);
  });
});
