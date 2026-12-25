import { describe, expect, it } from 'vitest';
import { buildAuditEntry } from './index.js';

const base = { actorId: 'actor', action: 'CHANGED', entityType: 'Thing', entityId: 'thing' };

describe('audit entry payloads', () => {
  it('keeps lists, texts and falsy values as they are', () => {
    const entry = buildAuditEntry({ ...base, before: [{ id: 't1' }], after: 'text' });
    expect(entry.before).toEqual([{ id: 't1' }]);
    expect(entry.after).toBe('text');
    expect(buildAuditEntry({ ...base, before: 0, after: false })).toMatchObject({
      before: 0,
      after: false,
    });
    expect(buildAuditEntry({ ...base, before: null }).before).toBeNull();
  });

  it('freezes a copy and leaves the objects of the caller writable', () => {
    const terms = { a: 1 };
    const entry = buildAuditEntry({ ...base, after: { terms }, metadata: { terms } });
    expect(Object.isFrozen(terms)).toBe(false);
    expect(Object.isFrozen((entry.after as { terms: object }).terms)).toBe(true);
  });

  it('stores what the database would store for a value with its own JSON form', () => {
    const decimal = { digits: [15], toJSON: () => '1.5' };
    const entry = buildAuditEntry({ ...base, after: { hours: decimal } as never });
    expect(entry.after).toEqual({ hours: '1.5' });
  });
});
