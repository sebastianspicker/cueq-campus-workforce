import { describe, expect, it, vi } from 'vitest';
import { bootstrapCapabilityGrants } from './capability-bootstrap.js';

const input = {
  granteeId: 'c00000000000000000000601',
  capabilities: ['personnel.read' as const, 'hr.reconcile' as const],
  reason: 'Go-live',
  apply: true,
};

function setup(activeGrants = 0) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]),
    person: { findUnique: vi.fn().mockResolvedValue({ id: input.granteeId }) },
    capabilityGrant: {
      count: vi.fn().mockResolvedValue(activeGrants),
      create: vi.fn().mockResolvedValue({ id: 'c00000000000000000000602' }),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const audit = { appendAudit: vi.fn() };
  const run = (apply = true) =>
    bootstrapCapabilityGrants(prisma as never, audit as never, { ...input, apply });
  return { tx, audit, run };
}

describe('first capability grant', () => {
  it('writes nothing in a dry run', async () => {
    const context = setup();

    await expect(context.run(false)).resolves.toMatchObject({ dryRun: true });
    expect(context.tx.capabilityGrant.create).not.toHaveBeenCalled();
    expect(context.audit.appendAudit).not.toHaveBeenCalled();
  });

  it('grants globally and audits every right as the system', async () => {
    const context = setup();

    await context.run();

    expect(context.tx.capabilityGrant.create).toHaveBeenCalledTimes(2);
    expect(context.audit.appendAudit).toHaveBeenCalledTimes(2);
    expect(context.audit.appendAudit.mock.calls[0]?.[0]).toMatchObject({
      actorId: 'system:bootstrap',
      action: 'CAPABILITY_GRANTED',
      after: { granteeId: input.granteeId, scope: 'GLOBAL' },
    });
  });

  it('refuses once any grant is active', async () => {
    const context = setup(1);

    await expect(context.run()).rejects.toThrow('already');
    expect(context.tx.capabilityGrant.create).not.toHaveBeenCalled();
  });
});
