import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../persistence/prisma.service.js';
import { CapabilityHelper } from './capability.helper.js';
import { EmploymentConfigurationService } from './employment-configuration.service.js';

const actor = 'c00000000000000000000701';

/** The person holds `personnel.manage` for one unit only. */
function setup() {
  const grant = { id: 'grant-1', scope: 'ORGANIZATION' };
  const prisma = {
    capabilityGrant: {
      // A search restricted to a scope finds only global grants, which this person lacks.
      findFirst: vi.fn(async ({ where }) =>
        where.AND.some((part: { OR?: object[] }) => part.OR?.some((o) => 'targetId' in o))
          ? null
          : grant,
      ),
    },
    employmentGroup: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
    holidayCalendar: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run(prisma)),
  };
  const service = new EmploymentConfigurationService(
    prisma as unknown as PrismaService,
    new CapabilityHelper(prisma as unknown as PrismaService),
    {} as never,
  );
  return { prisma, service };
}

describe('employment configuration catalogue', () => {
  it('lists groups and calendars for a unit-level manager and refuses creating', async () => {
    const { prisma, service } = setup();

    await expect(service.list(actor, 'groups', {})).resolves.toMatchObject({ items: [] });
    await expect(service.list(actor, 'calendars', {})).resolves.toMatchObject({ items: [] });
    await expect(
      service.createCalendar(actor, {
        code: 'c',
        name: 'C',
        version: 1,
        holidayDates: [],
        region: null,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.employmentGroup.create).not.toHaveBeenCalled();
  });
});

describe('creating an employment group', () => {
  const rule = {
    name: 'Leave',
    description: '',
    version: 1,
    effectiveFrom: '2027-01-01',
    effectiveTo: null,
    type: 'LEAVE_RULE',
    annualEntitlementDays: 30,
    fullTimeWeeklyHours: 39.83,
    workDaysPerWeek: 5,
    proRataOnEntry: true,
    proRataOnExit: true,
    carryOver: { enabled: false, maxDays: 0, forfeitureDeadline: '12-31' },
  };
  const group = (leavePolicy: object) => ({ code: 'tvl', name: 'TV-L', version: 2, leavePolicy });

  function admin() {
    const create = vi.fn(async ({ data }) => ({ id: 'group', ...data }));
    const tx = {
      capabilityGrant: { findFirst: vi.fn(async () => ({ id: 'grant', scope: 'GLOBAL' })) },
      employmentGroup: { create },
    };
    const prisma = { $transaction: async (run: (db: unknown) => unknown) => run(tx) };
    const service = new EmploymentConfigurationService(
      prisma as unknown as PrismaService,
      new CapabilityHelper(tx as unknown as PrismaService),
      { appendAudit: vi.fn() } as never,
    );
    return { create, service };
  }

  it('records id, author and time itself', async () => {
    const { create, service } = admin();
    await service.createGroup(actor, group(rule));
    expect(create.mock.calls[0]![0].data.leavePolicy).toMatchObject({
      id: 'tvl-2',
      createdBy: actor,
      createdAt: expect.stringMatching(/^\d{4}-/),
    });
  });

  it.each([
    { id: 'mine' },
    { createdBy: 'somebody else' },
    { createdAt: '2000-01-01T00:00:00.000Z' },
  ])('refuses a sent %o', async (forged) => {
    const { create, service } = admin();
    await expect(service.createGroup(actor, group({ ...rule, ...forged }))).rejects.toMatchObject({
      status: 400,
    });
    expect(create).not.toHaveBeenCalled();
  });
});
