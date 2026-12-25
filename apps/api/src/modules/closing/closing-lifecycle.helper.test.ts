import { ClosingStatus, Role } from '@cueq/database';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClosingLifecycleHelper } from './closing-lifecycle.helper.js';

const UNIT = 'ou-1';
const REASON = 'The team lead is on parental leave.';

type Actor = { id: string; role: Role; organizationUnitId: string };
const person = (role: Role, organizationUnitId = 'ou-hr', id = `${role}-1`): Actor => ({
  id,
  role,
  organizationUnitId,
});
const lead = person(Role.TEAM_LEAD, UNIT, 'lead-1');
const otherLead = person(Role.TEAM_LEAD, 'ou-2', 'lead-2');
const hr = person(Role.HR);
const secondHr = person(Role.HR, 'ou-hr', 'hr-2');
const admin = person(Role.ADMIN);
const employee = person(Role.EMPLOYEE, UNIT);

function fixture(
  initial: Record<string, unknown> = {},
  options: { exportRuns?: number; delegations?: Array<{ delegateId: string }> } = {},
) {
  const period: Record<string, unknown> = {
    id: 'period-1',
    organizationUnitId: UNIT,
    status: ClosingStatus.REVIEW,
    periodStart: new Date('2026-03-01T00:00:00.000Z'),
    periodEnd: new Date('2026-03-31T23:59:59.000Z'),
    leadApprovedAt: null,
    leadApprovedById: null,
    leadApprovalOverrideReason: null,
    hrApprovedAt: null,
    hrApprovedById: null,
    lockedAt: null,
    lockSource: null,
    reopenedAt: null,
    closedAt: null,
    ...initial,
  };
  const findRules = vi.fn(async ({ where }: { where: { delegateId: string } }) =>
    (options.delegations ?? []).find((rule) => rule.delegateId === where.delegateId),
  );
  const tx = {
    $queryRaw: async () => [{ acquired: true }],
    closingPeriod: {
      findUnique: async () => ({ ...period }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(period, data);
        return { ...period };
      },
    },
    exportRun: { count: async () => options.exportRuns ?? 0 },
    person: {
      findMany: async () => [
        { id: lead.id, role: lead.role, organizationUnitId: UNIT, employmentAssignments: [] },
      ],
    },
    workflowDelegationRule: { findFirst: findRules },
  };
  const appendAudit = vi.fn();
  let actor: Actor = hr;
  const helper = new ClosingLifecycleHelper(
    { $transaction: async (run: (client: typeof tx) => unknown) => run(tx) } as never,
    { personForUser: async () => actor } as never,
    { appendAudit } as never,
    { enqueueDomainEvent: vi.fn() } as never,
    { evaluate: async () => ({ hasErrors: false, items: [] }) } as never,
  );
  const as = (next: Actor) => {
    actor = next;
    return { subject: next.id, email: `${next.id}@example.test`, role: next.role, claims: {} };
  };
  return { helper, period, appendAudit, findRules, as };
}

describe('team-lead sign-off', () => {
  it('accepts the lead of the unit', async () => {
    const f = fixture();
    await f.helper.leadApproveClosing(f.as(lead), 'period-1');
    expect(f.period).toMatchObject({
      leadApprovedById: lead.id,
      leadApprovalOverrideReason: null,
    });
  });

  it.each([otherLead, employee])('refuses $id of $organizationUnitId', async (actor) => {
    const f = fixture();
    await expect(f.helper.leadApproveClosing(f.as(actor), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
    expect(f.period.leadApprovedAt).toBeNull();
  });

  it('accepts a deputy named by a delegation rule of a current lead of the unit', async () => {
    const f = fixture({}, { delegations: [{ delegateId: otherLead.id }] });
    await f.helper.leadApproveClosing(f.as(otherLead), 'period-1');
    expect(f.period.leadApprovedById).toBe(otherLead.id);
    expect(f.findRules).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ delegatorId: { in: [lead.id] }, isActive: true }),
      }),
    );
  });

  it.each([hr, admin])('asks $id for a reason to sign instead of the lead', async (actor) => {
    const f = fixture();
    await expect(f.helper.leadApproveClosing(f.as(actor), 'period-1')).rejects.toMatchObject({
      response: { code: 'CLOSING_LEAD_OVERRIDE_REASON_REQUIRED' },
    });
    expect(f.period.leadApprovedAt).toBeNull();
  });

  it('records an HR sign-off as an override and leaves the final approval to someone else', async () => {
    const f = fixture();
    await f.helper.leadApproveClosing(f.as(hr), 'period-1', { reason: REASON });
    expect(f.period).toMatchObject({ leadApprovedById: hr.id, leadApprovalOverrideReason: REASON });
    expect(f.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CLOSING_LEAD_APPROVED', reason: REASON }),
      expect.anything(),
    );

    await expect(f.helper.approveClosing(f.as(hr), 'period-1')).rejects.toMatchObject({
      status: 403,
      response: { code: 'CLOSING_SECOND_APPROVER_REQUIRED' },
    });
    await f.helper.approveClosing(f.as(secondHr), 'period-1');
    expect(f.period).toMatchObject({ status: ClosingStatus.CLOSED, hrApprovedById: secondHr.id });
  });
});

describe('HR approval', () => {
  const signed = { leadApprovedAt: new Date(), leadApprovedById: lead.id };

  it.each([hr, admin])('is given by $id after the lead', async (actor) => {
    const f = fixture(signed);
    await f.helper.approveClosing(f.as(actor), 'period-1');
    expect(f.period.status).toBe(ClosingStatus.CLOSED);
  });

  it.each([lead, employee])('is refused to $id', async (actor) => {
    const f = fixture(signed);
    await expect(f.helper.approveClosing(f.as(actor), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('needs the lead sign-off of a unit period', async () => {
    const f = fixture();
    await expect(f.helper.approveClosing(f.as(hr), 'period-1')).rejects.toThrow('Team-lead');
  });
});

describe('reopening', () => {
  it.each([ClosingStatus.REVIEW, ClosingStatus.CLOSED])(
    'from %s clears the approvals and keeps the cut-off job away',
    async (status) => {
      const f = fixture({
        status,
        leadApprovedAt: new Date(),
        leadApprovalOverrideReason: REASON,
      });
      await f.helper.reopenClosing(f.as(hr), 'period-1', { reason: REASON });
      expect(f.appendAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'CLOSING_REOPENED', reason: REASON }),
        expect.anything(),
      );
      expect(f.period).toMatchObject({
        status: ClosingStatus.OPEN,
        leadApprovedAt: null,
        leadApprovalOverrideReason: null,
        reopenedAt: expect.any(Date),
      });
    },
  );

  it.each([lead, employee])('is refused to $id', async (actor) => {
    const f = fixture();
    await expect(f.helper.reopenClosing(f.as(actor), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
  });

  it.each([ClosingStatus.REVIEW, ClosingStatus.CLOSED])(
    'is refused from %s once the month has been exported',
    async (status) => {
      const f = fixture({ status }, { exportRuns: 1 });
      await expect(f.helper.reopenClosing(f.as(hr), 'period-1')).rejects.toMatchObject({
        status: 409,
        response: { code: 'CLOSING_ALREADY_EXPORTED' },
      });
      expect(f.period.status).toBe(status);
    },
  );
});

describe('starting the review by hand', () => {
  afterEach(() => vi.unstubAllEnvs());
  const reopened = { status: ClosingStatus.OPEN, reopenedAt: new Date() };

  it.each([hr, admin])('lets $id start the review of a reopened period', async (actor) => {
    const f = fixture(reopened);
    await f.helper.startClosingReview(f.as(actor), 'period-1');
    expect(f.period).toMatchObject({ status: ClosingStatus.REVIEW, reopenedAt: null });
  });

  it('does not let a team lead do that', async () => {
    const f = fixture(reopened);
    await expect(f.helper.startClosingReview(f.as(lead), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('keeps other periods to the emergency switch and ADMIN', async () => {
    const f = fixture({ status: ClosingStatus.OPEN });
    await expect(f.helper.startClosingReview(f.as(admin), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
    vi.stubEnv('CLOSING_ALLOW_MANUAL_REVIEW_START', 'true');
    await expect(f.helper.startClosingReview(f.as(hr), 'period-1')).rejects.toMatchObject({
      status: 403,
    });
    await f.helper.startClosingReview(f.as(admin), 'period-1');
    expect(f.period.status).toBe(ClosingStatus.REVIEW);
  });
});
