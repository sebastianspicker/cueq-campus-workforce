import { describe, expect, it } from 'vitest';
import { documentScope } from './document-scope.js';

describe('document scope', () => {
  // The columns hold UTC without a zone; the database clock would follow the session time zone.
  it('compares grants with a bound moment', () => {
    const { sql } = documentScope('a', 'documents.read');

    expect(sql).not.toMatch(/CURRENT_TIMESTAMP|now\(\)/i);
    expect(sql).toContain(`g."activeFrom" <= (?::timestamptz AT TIME ZONE 'UTC')`);
  });
});
