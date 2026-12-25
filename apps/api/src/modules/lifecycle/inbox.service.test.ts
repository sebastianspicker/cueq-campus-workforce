import { describe, expect, it, vi } from 'vitest';
import { InboxService } from './inbox.service.js';

const rows = ['new', 'old'].map((id, index) => ({
  id,
  resourceType: 'LifecycleTask',
  resourceId: 'task',
  messageCode: 'TASK_DUE',
  readAt: null,
  createdAt: new Date(Date.UTC(2026, 0, 2 - index)),
}));

function setup() {
  const $queryRaw = vi.fn().mockResolvedValue(rows);
  const service = new InboxService({ $queryRaw } as never, {} as never);
  const query = (call: number) => $queryRaw.mock.calls[call]?.[0] as { sql: string };
  return { service, query };
}

it('counts open requests the person holds and unread notifications they may see', async () => {
  const count = vi.fn().mockResolvedValue(2);
  const $queryRaw = vi.fn().mockResolvedValue([{ count: 3 }]);
  const service = new InboxService(
    { $queryRaw, workflowInstance: { count } } as never,
    {} as never,
  );
  await expect(service.waiting('actor')).resolves.toEqual({ requests: 2, messages: 3 });
  expect(count).toHaveBeenCalledWith({
    where: { approverId: 'actor', status: { in: ['SUBMITTED', 'PENDING', 'ESCALATED'] } },
  });
  expect($queryRaw.mock.calls[0]?.[0].sql).toContain('n."readAt" IS NULL');
});

describe('InboxService list', () => {
  it('reads newest first and continues with older notifications', async () => {
    const { service, query } = setup();
    const first = await service.list('actor', { limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual(['new']);
    expect(query(0).sql).toContain('ORDER BY n."createdAt" DESC, n.id DESC');
    await service.list('actor', { limit: 1, cursor: first.nextCursor });
    expect(query(1).sql).toContain('(n."createdAt", n.id) < (');
  });

  it('shows only unread notifications on request and none of cancelled checklists', async () => {
    const { service, query } = setup();
    await service.list('actor', {});
    await service.list('actor', { unread: 'true' });
    expect(query(0).sql).not.toContain('n."readAt" IS NULL');
    expect(query(1).sql).toContain('n."readAt" IS NULL');
    expect(query(0).sql).toContain(`i.status <> 'CANCELLED'`);
  });
});

it('shows no notices about others to somebody who has left', async () => {
  const { service, query } = setup();
  await service.list('actor', {});
  const [before, absences] = query(0).sql.split(`n."resourceType" = 'Absence' AND EXISTS`);
  // The whole absence branch, and the HR part of the request branch, need a running appointment.
  expect(absences?.split('CASE n')[0]).toContain('FROM employment_assignments own');
  expect(before?.split(`n."resourceType" = 'WorkflowInstance'`)[1]).toMatch(
    /me\.role IN \('HR', 'ADMIN'\) AND EXISTS \(SELECT 1 FROM persons staff/,
  );
});
