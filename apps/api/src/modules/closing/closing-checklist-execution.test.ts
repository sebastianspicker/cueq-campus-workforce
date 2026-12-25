import { BadRequestException } from '@nestjs/common';
import { ClosingStatus, Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { ClosingChecklistHelper } from './closing-checklist.helper.js';
import { ClosingLifecycleHelper } from './closing-lifecycle.helper.js';

const periodId = 'period-1';
const user = { role: Role.HR } as never;

/** One appointment without any booking, so the checklist has an error. */
function fixture() {
  const calls: string[] = [];
  const period = {
    id: periodId,
    status: ClosingStatus.REVIEW,
    organizationUnitId: null,
    periodStart: new Date('2026-03-01T00:00:00.000Z'),
    periodEnd: new Date('2026-03-31T23:59:59.000Z'),
  };
  const none = { findMany: vi.fn(async () => []) };
  const tx = {
    closingPeriod: { findUnique: vi.fn(async () => period) },
    employmentAssignment: { findMany: vi.fn(async () => [{ id: 'a1', personId: 'p1' }]) },
    employmentTerm: none,
    booking: none,
    absence: none,
    workflowInstance: none,
    roster: none,
    timeAccount: none,
    person: none,
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) => {
      if (!sql.join('').includes('advisory')) return [];
      calls.push('lock');
      return [{ acquired: true }];
    }),
  };
  let inTransaction = false;
  // Only the transaction client exists: a query past it would wait for a second connection.
  const prisma = {
    $transaction: vi.fn(async (run: (client: unknown) => unknown) => {
      inTransaction = true;
      try {
        return await run(tx);
      } finally {
        inTransaction = false;
        calls.push('end');
      }
    }),
  };
  const personForUser = vi.fn(async () => {
    expect(inTransaction).toBe(false);
    return { id: 'hr', role: Role.HR, organizationUnitId: 'ou' };
  });
  const enqueueDomainEvent = vi.fn(async () => void calls.push('event'));
  const getThresholdsAt = vi.fn(async () => ({ dailyMaxMinutes: 600, minRestMinutes: 660 }));
  const reviewForClosing = vi.fn(async () => ({
    missing: [],
    expectsBookings: new Set(['a1']),
    expectedDays: new Map(),
    outsidePlan: [],
  }));
  const checklists = new ClosingChecklistHelper(
    prisma as never,
    { personForUser } as never,
    { enqueueDomainEvent } as never,
    { getThresholdsAt } as never,
    { reviewForClosing } as never,
  );
  const lifecycle = new ClosingLifecycleHelper(
    prisma as never,
    { personForUser } as never,
    {} as never,
    { enqueueDomainEvent } as never,
    checklists,
  );
  return {
    calls,
    tx,
    prisma,
    checklists,
    lifecycle,
    enqueueDomainEvent,
    getThresholdsAt,
    reviewForClosing,
  };
}

describe('reading the closing checklist', () => {
  it('uses one snapshot, takes no lock and sends no event', async () => {
    const f = fixture();
    const result = await f.checklists.closingChecklist(user, periodId);

    expect(result.hasErrors).toBe(true);
    expect(result.items.find((item) => item.code === 'MISSING_BOOKINGS')?.count).toBe(1);
    expect(f.calls).toEqual(['end']);
    expect(f.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' }),
    );
    expect(f.getThresholdsAt).toHaveBeenCalledWith(expect.any(Date), f.tx);
  });

  it('pages through the findings of one item', async () => {
    const f = fixture();
    f.tx.employmentAssignment.findMany.mockResolvedValue([
      { id: 'a1', personId: 'p1' },
      { id: 'a2', personId: 'p2' },
    ]);
    f.reviewForClosing.mockResolvedValue({
      missing: [],
      expectsBookings: new Set(['a1', 'a2']),
      expectedDays: new Map(),
      outsidePlan: [],
    });
    const page = (query: object) =>
      f.checklists.closingChecklistFindings(user, periodId, 'MISSING_BOOKINGS', query);

    const first = await page({ limit: '1' });
    expect(first.items.map((finding) => finding.personId)).toEqual(['p1']);
    const second = await page({ limit: '1', cursor: first.nextCursor });
    expect(second.items.map((finding) => finding.personId)).toEqual(['p2']);
    expect(second.nextCursor).toBeNull();
    await expect(
      f.checklists.closingChecklistFindings(user, periodId, 'NOPE', {}),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.checklists.closingChecklistFindings(
        { role: Role.TEAM_LEAD } as never,
        periodId,
        'MISSING_BOOKINGS',
        {},
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('approving with open errors', () => {
  it('computes the checklist once under both locks and reports after the rollback', async () => {
    const f = fixture();

    await expect(f.lifecycle.approveClosing(user, periodId)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(f.reviewForClosing).toHaveBeenCalledTimes(1);
    expect(f.calls).toEqual(['lock', 'lock', 'end', 'event']);
    expect(f.enqueueDomainEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'violation.detected' }),
      undefined,
    );
  });
});
