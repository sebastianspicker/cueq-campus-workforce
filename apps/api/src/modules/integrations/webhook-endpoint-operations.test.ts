import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@cueq/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeEndpointsForEvent } from './webhook-delivery-dispatch.js';
import { rotateWebhookSecret, setWebhookEndpointActive } from './webhook-endpoint-operations.js';
import { decryptWebhookSigningSecret } from './webhooks/webhook-secret-envelope.js';

const user = (role: Role) => ({ subject: 's', email: 'a@example.test', role, claims: {} });
const id = 'c00000000000000000000001';

type Row = { id: string; url: string; isActive: boolean; secretRef: string };

function setup() {
  const rows: Row[] = [{ id, url: 'https://a.example/', isActive: true, secretRef: 'old' }];
  const webhookEndpoint = {
    findUnique: async ({ where }: { where: { id: string } }) =>
      rows.find((row) => row.id === where.id) ?? null,
    findMany: async ({ where }: { where: { isActive: boolean } }) =>
      rows.filter((row) => row.isActive === where.isActive),
    update: async ({ data }: { data: Partial<Row> }) => {
      const updated = { ...rows[0]!, ...data };
      rows[0] = updated;
      const { secretRef: _secretRef, ...selected } = updated;
      return selected;
    },
  };
  const appendAudit = vi.fn();
  const dependencies = {
    prisma: { $transaction: (run: (tx: object) => unknown) => run({ webhookEndpoint }) },
    personHelper: { personForUser: async () => ({ id: 'admin-1' }) },
    auditHelper: { appendAudit },
  } as never;
  return { rows, webhookEndpoint, appendAudit, dependencies };
}

beforeEach(() => {
  vi.stubEnv('WEBHOOK_SECRET_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
});
afterEach(() => vi.unstubAllEnvs());

describe('webhook endpoint administration', () => {
  it('takes a deactivated endpoint out of delivery and audits the change once', async () => {
    const { webhookEndpoint, appendAudit, dependencies } = setup();
    const deactivate = () =>
      setWebhookEndpointActive(dependencies, user(Role.ADMIN), id, { isActive: false });
    await expect(deactivate()).resolves.toMatchObject({ isActive: false });
    await deactivate();

    const event = { eventType: 'booking.created', createdAt: new Date() };
    await expect(activeEndpointsForEvent(webhookEndpoint as never, event)).resolves.toEqual([]);
    expect(appendAudit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: 'WEBHOOK_ENDPOINT_DEACTIVATED', actorId: 'admin-1' }),
      expect.anything(),
    );
  });

  it('returns a new secret once, stores it encrypted and keeps it out of the audit entry', async () => {
    const { rows, appendAudit, dependencies } = setup();
    const { signingSecret } = await rotateWebhookSecret(dependencies, user(Role.ADMIN), id);

    expect(signingSecret).toMatch(/^[0-9a-f]{64}$/u);
    expect(rows[0]?.secretRef).not.toContain(signingSecret);
    expect(decryptWebhookSigningSecret(rows[0]?.secretRef ?? '', id)).toBe(signingSecret);
    expect(appendAudit.mock.calls[0]?.[0]).toMatchObject({ action: 'WEBHOOK_SECRET_ROTATED' });
    expect(JSON.stringify(appendAudit.mock.calls[0]?.[0])).not.toContain(signingSecret);
  });

  it('refuses HR users and unknown endpoints', async () => {
    const { appendAudit, dependencies } = setup();
    await expect(
      setWebhookEndpointActive(dependencies, user(Role.HR), id, { isActive: false }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(rotateWebhookSecret(dependencies, user(Role.HR), id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      rotateWebhookSecret(dependencies, user(Role.ADMIN), 'unknown'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(appendAudit).not.toHaveBeenCalled();
  });
});
