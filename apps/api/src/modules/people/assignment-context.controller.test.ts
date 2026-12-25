import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssignmentContextController } from './assignment-context.controller.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const appointment = (id: string, start: string, end: string | null) => ({
  id,
  label: id,
  legacy: false,
  employmentStartDate: day(start),
  employmentEndDate: end ? day(end) : null,
  createdAt: day('2026-01-01'),
});

afterEach(() => vi.useRealTimers());

describe('own appointments', () => {
  it('counts the days in Berlin, as the rights do', async () => {
    // 00:30 on 2 March in Berlin.
    vi.useFakeTimers({ now: new Date('2026-03-01T23:30:00.000Z') });
    const rows = [
      appointment('starting', '2026-03-02', null),
      appointment('ended', '2026-01-01', '2026-03-01'),
    ];
    const controller = new AssignmentContextController(
      { employmentAssignment: { findMany: async () => rows } } as never,
      { personForUser: async () => ({ id: 'person' }) } as never,
    );

    const page = await controller.list({} as never, {});

    expect(page.items.map(({ id, active }) => [id, active])).toEqual([
      ['starting', true],
      ['ended', false],
    ]);
  });
});
