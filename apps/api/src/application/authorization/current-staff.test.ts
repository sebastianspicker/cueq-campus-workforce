import { describe, expect, it } from 'vitest';
import {
  currentStaffWhere,
  currentTermSql,
  currentTermWhere,
  usableGrantSql,
  usableGrantWhere,
} from './current-staff.js';
import { nativeAuditVisibilitySql } from '../audit/native-audit-visibility.js';

// 30 September 22:30 UTC is already 1 October in Berlin.
const now = new Date('2026-09-30T22:30:00.000Z');
const october = new Date('2026-10-01T00:00:00.000Z');

describe('current staff', () => {
  const running = (today: Date) => [
    { OR: [{ employmentStartDate: null }, { employmentStartDate: { lte: today } }] },
    { OR: [{ employmentEndDate: null }, { employmentEndDate: { gte: today } }] },
  ];

  it('needs an appointment that runs on the Berlin calendar day', () => {
    for (const [moment, today] of [
      [now, october],
      [new Date('2026-09-30T21:30:00.000Z'), new Date('2026-09-30T00:00:00.000Z')],
    ] as const)
      expect(currentStaffWhere(moment)).toEqual({
        OR: [
          { employmentAssignments: { some: { AND: running(today) } } },
          // Only without any appointment do the dates on the person record count.
          { employmentAssignments: { none: {} }, AND: running(today) },
        ],
      });
  });

  it('judges terms by the same calendar day as the unit of a person', () => {
    expect(currentTermSql(now).values).toEqual(Array(4).fill(october));
    expect(currentTermWhere(now)).toMatchObject({ assignment: { AND: running(october) } });
  });

  it('leaves former staff only the grants to read their own data', () => {
    expect(usableGrantWhere(now).OR).toEqual([
      { scope: 'SELF', capability: { in: ['personnel.read', 'documents.read'] } },
      { grantee: currentStaffWhere(now) },
    ]);
    const { sql, values } = usableGrantSql(now);
    expect(sql).toContain('staff."employmentEndDate" >=');
    expect(values).toEqual(['personnel.read', 'documents.read', ...Array(4).fill(october)]);
  });

  it('applies to raw audit queries, comparing with a bound moment', () => {
    const { sql } = nativeAuditVisibilitySql('actor');

    expect(sql).toContain('staff."employmentEndDate"');
    expect(sql).toContain(`g."activeFrom" <= (?::timestamptz AT TIME ZONE 'UTC')`);
    expect(sql).not.toMatch(/CURRENT_TIMESTAMP|now\(\)/i);
  });
});
