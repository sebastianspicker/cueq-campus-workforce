import { describe, expect, it, vi } from 'vitest';
import { bookingRow, hr, person, world } from './__tests__/oncall-world.js';

const check = (f: ReturnType<typeof world>, nextShiftStart = '2099-03-03T07:00:00.000Z') =>
  f.service.onCallCompliance(hr, person, nextShiftStart);
const callOut = (start: string, end: string) => ({
  startTime: new Date(start),
  endTime: new Date(end),
});

describe('rest before the next shift', () => {
  it('sees work punched at night that nobody has reported as a call-out', async () => {
    const f = world();
    f.db.booking.findMany.mockResolvedValue([
      bookingRow('2099-03-03T00:30:00Z', '2099-03-03T03:00:00Z'),
    ]);

    await expect(check(f)).resolves.toMatchObject({
      compliant: false,
      restHoursAfterDeployment: 4,
    });
  });

  it('accepts a full rest between the previous work and the call-out', async () => {
    const f = world();
    f.db.booking.findMany.mockResolvedValue([
      bookingRow('2099-03-02T07:00:00Z', '2099-03-02T15:00:00Z'),
    ]);
    f.db.onCallDeployment.findMany.mockResolvedValue([
      callOut('2099-03-03T04:00:00Z', '2099-03-03T05:00:00Z'),
    ]);

    await expect(check(f)).resolves.toMatchObject({ compliant: true });
  });

  it('reports a call-out that leaves no full rest on either side', async () => {
    const f = world();
    f.db.booking.findMany.mockResolvedValue([
      bookingRow('2099-03-02T13:00:00Z', '2099-03-02T21:00:00Z'),
    ]);
    f.db.onCallDeployment.findMany.mockResolvedValue([
      callOut('2099-03-03T00:00:00Z', '2099-03-03T01:00:00Z'),
    ]);

    await expect(check(f)).resolves.toMatchObject({
      compliant: false,
      restHoursAfterDeployment: 6,
    });
  });
});

describe('on-call lists', () => {
  it('name the person and the unit', async () => {
    const f = world();
    Object.assign(f.db.onCallRotation, {
      findMany: async () => [
        {
          id: 'r',
          startTime: new Date('2099-03-01T00:00:00Z'),
          endTime: new Date('2099-03-08T00:00:00Z'),
          person: { firstName: 'Ada', lastName: 'Lovelace' },
          organizationUnit: { name: 'Gate' },
        },
      ],
    });

    await expect(f.service.listOnCallRotations(hr, {})).resolves.toMatchObject({
      items: [{ firstName: 'Ada', lastName: 'Lovelace', organizationUnitName: 'Gate' }],
    });
  });

  it('can start with the latest, for looking back', async () => {
    const f = world();
    const findMany = vi.fn(async (_query: unknown) => []);
    Object.assign(f.db.onCallRotation, { findMany });
    await f.service.listOnCallRotations(hr, { order: 'desc' });
    await f.service.listOnCallRotations(hr, {});
    expect(findMany.mock.calls.map(([query]) => query)).toMatchObject([
      { orderBy: [{ startTime: 'desc' }, { id: 'desc' }] },
      { orderBy: [{ startTime: 'asc' }, { id: 'asc' }] },
    ]);
  });
});
