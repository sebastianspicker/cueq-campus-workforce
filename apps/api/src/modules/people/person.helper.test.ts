import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { PersonHelper } from './person.helper.js';

type Bounds = {
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
  organizationUnitId: string;
};
type Appointment = {
  employmentStartDate?: Date | null;
  employmentEndDate?: Date | null;
  terms: Bounds[];
};
type TermsWhere = {
  AND: [
    { OR: [unknown, { effectiveFrom: { lte: Date } }] },
    { OR: [unknown, { effectiveTo: { gt: Date } }] },
  ];
};

/** Returns the appointments in the given order and applies the term filter of the query. */
function helperFor(appointments: Appointment[]) {
  const findUnique = vi.fn(
    async ({
      include,
    }: {
      include?: { employmentAssignments?: { select: { terms: { where: TermsWhere } } } };
    }) => {
      const where = include?.employmentAssignments?.select.terms.where;
      const from = where?.AND[0].OR[1].effectiveFrom.lte;
      const to = where?.AND[1].OR[1].effectiveTo.gt;
      return {
        id: 'p1',
        email: 'ada@example.test',
        role: Role.TEAM_LEAD,
        organizationUnitId: 'unit-record',
        ...(include
          ? {
              employmentAssignments: appointments.map((appointment) => ({
                employmentStartDate: appointment.employmentStartDate ?? null,
                employmentEndDate: appointment.employmentEndDate ?? null,
                terms: appointment.terms.filter(
                  (term) =>
                    (!term.effectiveFrom || term.effectiveFrom <= from!) &&
                    (!term.effectiveTo || term.effectiveTo > to!),
                ),
              })),
            }
          : {}),
      };
    },
  );
  const prisma = { person: { findUnique, findFirst: vi.fn().mockResolvedValue({ id: 'p1' }) } };
  return new PersonHelper(prisma as never);
}

const user = { subject: 'p1', email: 'ada@example.test', role: Role.TEAM_LEAD, claims: {} };
const unitOf = async (appointments: Appointment[]) =>
  (await helperFor(appointments).personForUser(user)).organizationUnitId;
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('PersonHelper unit', () => {
  it('follows the term that is effective on the Berlin calendar day', async () => {
    vi.useFakeTimers();
    try {
      const appointment = {
        terms: [
          { effectiveTo: day('2027-01-01'), organizationUnitId: 'unit-a' },
          { effectiveFrom: day('2027-01-01'), organizationUnitId: 'unit-b' },
        ],
      };
      vi.setSystemTime(new Date('2026-12-31T22:30:00.000Z'));
      expect(await unitOf([appointment])).toBe('unit-a');
      // 23:30 UTC is already 1 January in Berlin.
      vi.setSystemTime(new Date('2026-12-31T23:30:00.000Z'));
      expect(await unitOf([appointment])).toBe('unit-b');
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes the oldest current appointment only', async () => {
    const ended = { employmentEndDate: day('2020-01-31'), terms: [{ organizationUnitId: 'old' }] };
    const first = { terms: [{ organizationUnitId: 'unit-a' }] };
    const second = { terms: [{ organizationUnitId: 'unit-b' }] };
    expect(await unitOf([ended, first, second])).toBe('unit-a');
  });

  it('keeps the person record only for people without any appointment', async () => {
    expect(await unitOf([])).toBe('unit-record');
    const ended = { employmentEndDate: day('2020-01-31'), terms: [{ organizationUnitId: 'old' }] };
    expect(await unitOf([ended])).toBe('');
  });
});
