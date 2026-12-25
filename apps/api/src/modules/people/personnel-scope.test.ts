import { describe, expect, it, vi } from 'vitest';
import { PersonnelQueryService } from './personnel-query.service.js';
import { personnelScope } from './personnel-scope.js';

// Time columns hold UTC without a zone, so PostgreSQL's own clock depends on the session time zone.
const databaseClock = /CURRENT_TIMESTAMP|now\(\)/i;

describe('personnel scope', () => {
  it('compares grants and terms with a bound moment', () => {
    const { sql } = personnelScope('a', 'personnel.read');

    expect(sql).not.toMatch(databaseClock);
    expect(sql).toContain(`g."activeFrom" <= (?::timestamptz AT TIME ZONE 'UTC')`);
  });

  it('binds the moment in the directory and the organization list', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);
    const service = new PersonnelQueryService({ $queryRaw } as never, {} as never);

    await service.directory('a', { organizationUnitId: 'c'.padEnd(25, '1') });
    await service.organizations('a', {});

    expect($queryRaw).toHaveBeenCalledTimes(2);
    for (const [query] of $queryRaw.mock.calls) expect(query.sql).not.toMatch(databaseClock);
  });
});

describe('default self-service rights', () => {
  it('come from the shared grant source, which leaves former staff out', () => {
    const { sql } = personnelScope('a', 'personnel.read');

    expect(sql).not.toMatch(/FROM "?capability_grants"? g\b/);
    // Own-data rights of former staff stay explicit grants; a default never reaches them.
    expect(sql).toMatch(/FROM default_capabilities d CROSS JOIN persons holder/);
    expect(sql).toContain('EXISTS (SELECT 1 FROM persons staff WHERE staff.id = holder.id');
  });
});
