import { describe, expect, it, vi } from 'vitest';
import { AssignmentHelper } from './assignment.helper.js';

const assignment = {
  id: 'appointment-1',
  personId: 'porter',
  employmentStartDate: null,
  employmentEndDate: null,
};

function term(id: string, from: string | null, to: string | null, supervisorId: string) {
  return {
    id,
    assignmentId: assignment.id,
    effectiveFrom: from ? new Date(from) : null,
    effectiveTo: to ? new Date(to) : null,
    organizationUnitId: 'gate',
    supervisorId,
    workTimeModelId: null,
    weeklyHours: null,
    dailyTargetHours: null,
    workingDays: [1, 2, 3, 4, 5],
    employmentGroupId: null,
    holidayCalendarId: null,
    policyReferences: null,
  };
}

const terms = [
  term('old', null, '2026-07-01T00:00:00.000Z', 'lead-old'),
  term('new', '2026-07-01T00:00:00.000Z', null, 'lead-new'),
];
const db = {
  employmentAssignment: {
    findMany: vi.fn().mockResolvedValue([assignment]),
    findFirst: vi.fn().mockResolvedValue(assignment),
  },
  employmentTerm: {
    findMany: vi.fn(async ({ where }) => {
      const before = where.AND?.[0].OR[1].effectiveFrom;
      if (!before) return terms;
      return terms.filter(
        (entry) =>
          !entry.effectiveFrom ||
          (before.lt ? entry.effectiveFrom < before.lt : entry.effectiveFrom <= before.lte),
      );
    }),
  },
};
const helper = new AssignmentHelper(db as never);
const from = new Date('2026-06-30T20:00:00.000Z');
const to = new Date('2026-07-01T04:00:00.000Z');

describe('a night over a change of supervisor', () => {
  it('belongs to the terms at its start when only appointment and unit matter', async () => {
    const resolved = await helper.resolveInterval('porter', from, to, undefined, db as never, {
      termsAtStart: true,
    });
    expect(resolved).toMatchObject({ supervisorId: 'lead-old', organizationUnitId: 'gate' });
    await expect(helper.assertUnchanged(db as never, resolved, from, to)).resolves.toMatchObject({
      supervisorId: 'lead-old',
    });
    const [batched] = await helper.resolveIntervals(
      [{ personId: 'porter', from, to, termsAtStart: true }],
      db as never,
    );
    expect(batched).toMatchObject({ supervisorId: 'lead-old' });
  });

  it('still needs one set of terms for everything else', async () => {
    await expect(helper.resolveInterval('porter', from, to)).rejects.toMatchObject({
      response: { code: 'INCOMPATIBLE_TERMS' },
    });
  });
});
