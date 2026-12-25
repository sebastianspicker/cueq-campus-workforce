import { describe, expect, it, vi } from 'vitest';
import { listOnCallPeople } from './oncall-people.js';

const unit = `c${'unit'.padStart(23, '0')}`;
const other = `c${'other'.padStart(23, '0')}`;
const actor = { organizationUnitId: unit };
const db = () => ({
  employmentAssignment: {
    findMany: vi.fn().mockResolvedValue([
      {
        id: 'appointment',
        label: 'Ausleihe',
        personId: 'ada',
        person: { firstName: 'Ada', lastName: 'Adler' },
      },
    ]),
  },
});
const as = (role: string) => ({ role }) as never;

describe('people for on-call rotations', () => {
  it('names the appointments of the unit for a planner and a lead there', async () => {
    for (const role of ['SHIFT_PLANNER', 'TEAM_LEAD']) {
      await expect(
        listOnCallPeople(db() as never, as(role), actor, { organizationUnitId: unit }),
      ).resolves.toEqual({
        items: [
          {
            assignmentId: 'appointment',
            personId: 'ada',
            label: 'Ausleihe',
            firstName: 'Ada',
            lastName: 'Adler',
          },
        ],
      });
    }
  });

  it('refuses another unit to all but HR, and everything to employees', async () => {
    const store = db();
    for (const [role, organizationUnitId] of [
      ['SHIFT_PLANNER', other],
      ['TEAM_LEAD', other],
      ['EMPLOYEE', unit],
    ] as const) {
      await expect(
        listOnCallPeople(store as never, as(role), actor, { organizationUnitId }),
      ).rejects.toThrow('own unit');
    }
    expect(store.employmentAssignment.findMany).not.toHaveBeenCalled();
    await expect(
      listOnCallPeople(store as never, as('HR'), actor, { organizationUnitId: other }),
    ).resolves.toMatchObject({ items: [{ personId: 'ada' }] });
  });
});
