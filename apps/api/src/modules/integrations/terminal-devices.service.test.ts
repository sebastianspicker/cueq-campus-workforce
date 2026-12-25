import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { TerminalDevicesService } from './terminal-devices.service.js';

const user = { subject: 'admin', email: 'admin@example.test', role: Role.ADMIN, claims: {} };
const stored = {
  id: 'device-1',
  terminalId: 'T-01',
  name: 'Gate',
  isActive: true,
  lastSeenAt: null,
  lastErrorCount: 0,
  createdAt: new Date('2026-08-04T08:00:00.000Z'),
};

function setup(existing: typeof stored | null) {
  const terminalDevice = {
    findUnique: vi.fn().mockResolvedValue(existing),
    create: vi.fn(async ({ data }: { data: object }) => ({ ...stored, ...data })),
    update: vi.fn(async ({ data }: { data: object }) => ({ ...stored, ...data })),
  };
  const appendAudit = vi.fn();
  const service = new TerminalDevicesService(
    { $transaction: (run: (tx: object) => unknown) => run({ terminalDevice }) } as never,
    { personForUser: async () => ({ id: 'admin-1' }) } as never,
    { appendAudit } as never,
  );
  return { terminalDevice, appendAudit, service };
}

describe('terminal registration', () => {
  it('registers a terminal once, with an audit entry', async () => {
    const { appendAudit, service } = setup(null);
    await expect(service.register(user, { terminalId: ' T-02 ' })).resolves.toMatchObject({
      terminalId: 'T-02',
      name: 'T-02',
    });
    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'admin-1', action: 'TERMINAL_REGISTERED' }),
      expect.anything(),
    );

    await expect(
      setup(stored).service.register(user, { terminalId: 'T-01' }),
    ).rejects.toMatchObject({ response: { code: 'TERMINAL_ALREADY_REGISTERED' } });
  });

  it('deactivates a terminal and stays silent when nothing changes', async () => {
    const { terminalDevice, appendAudit, service } = setup(stored);
    await service.setActive(user, stored.id, { isActive: true });
    expect(terminalDevice.update).not.toHaveBeenCalled();

    await expect(service.setActive(user, stored.id, { isActive: false })).resolves.toMatchObject({
      isActive: false,
    });
    expect(appendAudit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: 'TERMINAL_DEACTIVATED',
        before: { isActive: true },
        after: { terminalId: 'T-01', isActive: false },
      }),
      expect.anything(),
    );
  });

  it('answers 404 for an unknown terminal', async () => {
    await expect(setup(null).service.setActive(user, 'x', { isActive: false })).rejects.toThrow(
      /Terminal not found/u,
    );
  });
});
