import { Prisma } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { AbsenceDaysService } from './absence-days.service.js';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const from = day('2099-02-01');

function setup(days: number) {
  const tx = {
    absence: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: 'leave',
          startDate: day('2099-08-03'),
          endDate: day('2099-08-14'),
          days: new Prisma.Decimal(days),
        },
      ]),
      update: vi.fn(),
    },
  };
  const audit = { appendAudit: vi.fn() };
  // Monday 3 to Friday 14 August 2099, with a holiday on Wednesday the 5th.
  const recount = (holidayDates = ['2099-08-05']) =>
    new AbsenceDaysService(audit as never).recount(tx as never, {
      actorId: 'hr',
      assignmentId: 'appointment',
      from,
      workingDays: [1, 3],
      holidayCalendar: { holidayDates, region: null },
    });
  return { tx, audit, recount };
}

describe('recounting leave days', () => {
  it('stores and records the new number for planned leave after the change only', async () => {
    const { tx, audit, recount } = setup(9);
    await expect(recount()).resolves.toEqual([
      expect.objectContaining({ id: 'leave', previousDays: 9, days: 3 }),
    ]);
    expect(tx.absence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          assignmentId: 'appointment',
          status: { in: ['REQUESTED', 'APPROVED'] },
          startDate: { gte: from },
        },
      }),
    );
    expect(tx.absence.update).toHaveBeenCalledWith({ where: { id: 'leave' }, data: { days: 3 } });
    expect(audit.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ before: { days: 9 }, after: { days: 3 } }),
      tx,
    );
  });

  it('writes nothing when the number stays the same', async () => {
    const { tx, recount } = setup(3);
    await expect(recount()).resolves.toEqual([]);
    expect(tx.absence.update).not.toHaveBeenCalled();
  });

  it('refuses a calendar without the year of the leave', async () => {
    await expect(setup(9).recount(['2098-12-25'])).rejects.toMatchObject({ status: 409 });
  });
});
