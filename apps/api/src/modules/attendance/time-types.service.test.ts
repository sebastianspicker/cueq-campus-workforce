import { expect, it, vi } from 'vitest';
import { TimeTypesService } from './time-types.service.js';

it('lists only active time types ordered by code as contract-shaped DTOs', async () => {
  const at = new Date('2026-03-01T08:00:00.000Z');
  const iso = '2026-03-01T08:00:00.000Z';
  const findMany = vi.fn(async () => [
    {
      id: 'work',
      code: 'WORK',
      name: 'Arbeitszeit',
      nameEn: 'Work time',
      category: 'WORK',
      isActive: true,
      createdAt: at,
      updatedAt: at,
    },
    {
      id: 'pause',
      code: 'PAUSE',
      name: 'Pause',
      nameEn: null,
      category: 'PAUSE',
      isActive: true,
      createdAt: at,
      updatedAt: at,
    },
  ]);
  const service = new TimeTypesService(
    { timeType: { findMany } } as never,
    {} as never,
    {} as never,
  );

  await expect(service.listActive()).resolves.toEqual([
    {
      id: 'work',
      code: 'WORK',
      name: 'Arbeitszeit',
      nameEn: 'Work time',
      category: 'WORK',
      isActive: true,
      createdAt: iso,
      updatedAt: iso,
    },
    {
      id: 'pause',
      code: 'PAUSE',
      name: 'Pause',
      nameEn: null,
      category: 'PAUSE',
      isActive: true,
      createdAt: iso,
      updatedAt: iso,
    },
  ]);
  expect(findMany).toHaveBeenCalledWith({
    where: { isActive: true },
    orderBy: { code: 'asc' },
  });
});

it('lets HR add, rename and switch off time types, with an audit entry', async () => {
  const row = {
    id: 'type',
    code: 'STANDBY',
    name: 'Bereitschaft',
    nameEn: null,
    category: 'WORK',
    isActive: true,
    createdAt: new Date('2026-03-01T08:00:00.000Z'),
    updatedAt: new Date('2026-03-01T08:00:00.000Z'),
  };
  const tx = {
    timeType: {
      findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValue(row),
      create: vi.fn(async () => row),
      update: vi.fn(async ({ data }) => ({ ...row, ...data })),
    },
  };
  const appendAudit = vi.fn();
  const service = new TimeTypesService(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: 'hr' }) } as never,
    { appendAudit } as never,
  );
  const hr = { role: 'HR' } as never;

  await service.create(hr, { code: 'STANDBY', name: 'Bereitschaft', category: 'WORK' });
  await expect(service.update(hr, 'type', { isActive: false })).resolves.toMatchObject({
    isActive: false,
  });
  await expect(
    service.create(hr, { code: 'STANDBY', name: 'Zweite', category: 'WORK' }),
  ).rejects.toMatchObject({ response: { code: 'TIME_TYPE_CODE_TAKEN' } });
  await expect(service.update(hr, 'type', { category: 'PAUSE' })).rejects.toThrow();

  expect(appendAudit.mock.calls.map(([entry]) => entry.action)).toEqual([
    'TIME_TYPE_CREATED',
    'TIME_TYPE_UPDATED',
  ]);
});

it('keeps the two time types that cueq books by itself switched on', async () => {
  const tx = {
    timeType: { findUnique: vi.fn().mockResolvedValue({ code: 'DEPLOYMENT', isActive: true }) },
  };
  const service = new TimeTypesService(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: 'hr' }) } as never,
    {} as never,
  );

  await expect(
    service.update({ role: 'HR' } as never, 'type', { isActive: false }),
  ).rejects.toMatchObject({ response: { code: 'TIME_TYPE_REQUIRED' } });
});
