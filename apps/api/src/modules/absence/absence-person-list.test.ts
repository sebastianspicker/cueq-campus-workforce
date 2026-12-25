import { describe, expect, it, vi } from 'vitest';
import { Role } from '@cueq/database';
import { listPersonAbsences } from './absence-person-list.js';

const ids = {
  actor: 'c00000000000000000000001',
  person: 'c00000000000000000000002',
  appointment: 'c00000000000000000000003',
};

const at = new Date('2026-07-01T00:00:00.000Z');
const row = {
  id: 'c00000000000000000000004',
  personId: ids.person,
  assignmentId: ids.appointment,
  type: 'SICK',
  status: 'APPROVED',
  startDate: at,
  endDate: at,
  days: { toNumber: () => 1 },
  note: 'private',
  createdAt: at,
  updatedAt: at,
};

describe("another person's absences", () => {
  it('lists those of one appointment in the range and records the read', async () => {
    const findMany = vi.fn().mockResolvedValue([row]);
    const db = {
      absence: { findMany },
      auditEntry: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const audit = { appendAuditMany: vi.fn() };
    const page = await listPersonAbsences(
      db as never,
      audit,
      { id: ids.actor, role: Role.HR },
      {
        personId: ids.person,
        assignmentId: ids.appointment,
        from: '2026-01-01',
        to: '2026-12-31',
      },
    );
    expect(findMany.mock.calls[0]![0].where).toMatchObject({
      personId: ids.person,
      assignmentId: ids.appointment,
      startDate: { lte: new Date('2026-12-31') },
      endDate: { gte: new Date('2026-01-01') },
    });
    expect(page.items).toMatchObject([{ id: row.id, note: 'private' }]);
    expect(audit.appendAuditMany).toHaveBeenCalledWith([
      expect.objectContaining({ entityId: ids.person, after: { part: 'absences' } }),
    ]);
  });
});
