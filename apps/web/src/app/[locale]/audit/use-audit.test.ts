import { expect, it } from 'vitest';
import { auditEntriesPath } from './use-audit';

it('asks for whole Berlin days, also across a clock change', () => {
  const filter = { action: '', entityType: '', actorId: '', entityId: '' };
  const query = (from: string, to: string) =>
    Object.fromEntries(
      new URL(auditEntriesPath({ ...filter, from, to }), 'https://cueq.example').searchParams,
    );
  expect(query('2026-06-01', '2026-06-30')).toEqual({
    from: '2026-05-31T22:00:00.000Z',
    to: '2026-06-30T21:59:59.999Z',
  });
  expect(query('2026-10-25', '2026-10-25')).toEqual({
    from: '2026-10-24T22:00:00.000Z',
    to: '2026-10-25T22:59:59.999Z',
  });
});
