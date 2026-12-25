/** A consent is for the shift as it was; a moved shift is put to the colleague again. */
import { describe, expect, it, vi } from 'vitest';
import { WorkflowSwapConsentService } from './workflow-swap-consent.service.js';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const shift = {
  id: id(1),
  rosterId: id(2),
  startTime: new Date('2099-08-21T20:00:00.000Z'),
  endTime: new Date('2099-08-22T04:00:00.000Z'),
  updatedAt: new Date('2026-08-02T00:00:00.000Z'),
  shiftType: 'NIGHT',
  roster: { organizationUnitId: id(3), organizationUnit: { name: 'Gate' } },
};

function world(consent: object) {
  const workflow = {
    id: id(4),
    type: 'SHIFT_SWAP',
    status: 'PENDING',
    requesterId: id(5),
    requestPayload: {
      shiftId: shift.id,
      fromPersonId: id(5),
      toPersonId: id(6),
      reason: 'Family appointment that day.',
      ...consent,
    },
  };
  const db = {
    workflowInstance: {
      findMany: vi.fn().mockResolvedValue([workflow]),
      findUnique: vi.fn().mockResolvedValue(workflow),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    shift: {
      findMany: vi.fn().mockResolvedValue([shift]),
      findUnique: vi.fn().mockResolvedValue(shift),
    },
    person: {
      findMany: vi.fn().mockResolvedValue([{ id: id(5), firstName: 'Ada', lastName: 'L' }]),
    },
    booking: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  const service = new WorkflowSwapConsentService(
    { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } as never,
    { personForUser: vi.fn().mockResolvedValue({ id: id(6) }) } as never,
    { appendAudit: vi.fn() } as never,
    { append: vi.fn() },
  );
  return { db, service };
}

const consented = (start: Date, end: Date) => ({
  targetConsentAt: '2026-08-01T00:00:00.000Z',
  consentShiftStart: start.toISOString(),
  consentShiftEnd: end.toISOString(),
});

describe('consent to a swap', () => {
  it('stores the times it was given for', async () => {
    const f = world({});
    await f.service.answer({} as never, id(4), { accept: true });

    expect(f.db.workflowInstance.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          requestPayload: expect.objectContaining({
            consentShiftStart: shift.startTime.toISOString(),
            consentShiftEnd: shift.endTime.toISOString(),
          }),
        },
      }),
    );
  });

  it('asks again when the shift has moved since', async () => {
    const f = world(consented(new Date('2099-08-21T06:00:00Z'), new Date('2099-08-21T14:00:00Z')));

    await expect(f.service.pending({} as never)).resolves.toMatchObject({
      items: [{ workflowId: id(4) }],
    });
    await expect(f.service.answer({} as never, id(4), { accept: true })).resolves.toMatchObject({
      accepted: true,
    });
  });

  it('does not ask about the same times twice', async () => {
    const f = world(consented(shift.startTime, shift.endTime));

    await expect(f.service.pending({} as never)).resolves.toEqual({ items: [] });
    await expect(f.service.answer({} as never, id(4), { accept: false })).rejects.toMatchObject({
      response: { code: 'SHIFT_SWAP_ALREADY_ANSWERED' },
    });
  });
});
