import { describe, expect, it, vi } from 'vitest';
import { Role, WorkflowStatus, WorkflowType, type WorkflowInstance } from '@cueq/database';
import {
  availableWorkflowActions,
  ensureMayAccessWorkflow,
  loadTakeOver,
  mayTakeOver,
  mayViewWorkflowReason,
} from './workflow-action-visibility.js';

const workflow = {
  id: 'w1',
  type: WorkflowType.LEAVE_REQUEST,
  status: WorkflowStatus.PENDING,
  requesterId: 'u1',
  approverId: 'u1',
} as WorkflowInstance;

const holding = { takeOver: false, supervises: false, stillDecides: false };
const takingOver = { ...holding, takeOver: true };
const everything = { takeOver: true, supervises: true, stillDecides: true };

describe('workflow action visibility', () => {
  it('offers no approval to the requester even when they are the approver', () => {
    const actions = availableWorkflowActions(
      workflow,
      { id: 'u1', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' },
      holding,
    );
    expect(actions).toEqual(['CANCEL']);
  });

  it('offers approval to a distinct approver', () => {
    const actions = availableWorkflowActions(
      { ...workflow, approverId: 'u2' },
      { id: 'u2', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' },
      holding,
    );
    expect(actions).toEqual(['APPROVE', 'REJECT', 'DELEGATE']);
  });

  it('does not expose reasons to arbitrary team leads', () => {
    const actor = { id: 'u3', role: Role.TEAM_LEAD, organizationUnitId: 'unit-b' };
    const other = { ...workflow, approverId: 'u2' };
    expect(mayViewWorkflowReason(other, actor, holding)).toBe(false);
    expect(mayViewWorkflowReason(other, { ...actor, role: Role.HR }, holding)).toBe(true);
  });

  const hr = { id: 'hr2', role: Role.HR, organizationUnitId: 'unit-b' };
  const held = { ...workflow, approverId: 'u2', subjectPersonId: 'u1' };

  it('lets HR and admins take over what is escalated, unassigned or with HR anyway', () => {
    const admin = { ...hr, role: Role.ADMIN };
    const lead = { ...hr, role: Role.TEAM_LEAD };
    const escalated = { ...held, status: WorkflowStatus.ESCALATED };
    expect(mayTakeOver(escalated, hr, Role.TEAM_LEAD)).toBe(true);
    expect(mayTakeOver({ ...held, approverId: null }, admin, null)).toBe(true);
    expect(mayTakeOver(held, hr, Role.ADMIN)).toBe(true);
    expect(mayTakeOver(escalated, lead, Role.HR)).toBe(false);
    expect(availableWorkflowActions(escalated, hr, takingOver)).toEqual([
      'APPROVE',
      'REJECT',
      'DELEGATE',
    ]);
  });

  it('leaves a request with its line manager until it escalates', async () => {
    const findUnique = vi.fn(async () => ({ role: Role.TEAM_LEAD }));
    const db = { person: { findUnique } } as never;
    expect(await loadTakeOver(db, held, hr)).toBe(false);
    expect(availableWorkflowActions(held, hr, holding)).toEqual([]);
    // An approver who no longer exists as a person counts as somebody else's request.
    findUnique.mockResolvedValueOnce(null as never);
    expect(await loadTakeOver(db, held, hr)).toBe(false);
  });

  it('lets a supervisor without the role and an earlier approver decide, but not hand on', () => {
    const employee = { id: 'u2', role: Role.EMPLOYEE, organizationUnitId: 'unit-a' };
    expect(availableWorkflowActions(held, employee, holding)).toEqual([]);
    expect(availableWorkflowActions(held, employee, { ...holding, supervises: true })).toEqual([
      'APPROVE',
      'REJECT',
    ]);
    // Supervising somebody is not enough: the request has to be theirs.
    const other = { ...employee, id: 'u7' };
    expect(availableWorkflowActions(held, other, { ...holding, supervises: true })).toEqual([]);
    const lead = { ...other, role: Role.TEAM_LEAD };
    const standing = { ...holding, stillDecides: true };
    expect(availableWorkflowActions(held, lead, standing)).toEqual(['APPROVE', 'REJECT']);
    expect(mayViewWorkflowReason(held, lead, standing)).toBe(true);
  });

  it('never lets the person a request is about decide it, whoever filed it', () => {
    const filedByHr = { ...held, requesterId: 'hr1', subjectPersonId: 'u2' };
    const subject = { id: 'u2', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' };
    expect(availableWorkflowActions(filedByHr, subject, everything)).toEqual([]);
    expect(availableWorkflowActions(filedByHr, { ...subject, role: Role.HR }, everything)).toEqual(
      [],
    );
  });

  it('never lets the person who is to take over a shift decide the swap', () => {
    const swap = {
      ...held,
      type: WorkflowType.SHIFT_SWAP,
      requestPayload: { fromPersonId: 'u1', toPersonId: 'hr2' },
    };
    expect(availableWorkflowActions(swap, hr, everything)).toEqual([]);
  });

  it('shows a request to its subject and to a former approver, the latter without reasons', () => {
    const passedOn = { ...held, requesterId: 'hr1', delegationTrail: ['u5', 'u2'] };
    const lead = { id: 'u5', role: Role.TEAM_LEAD, organizationUnitId: 'unit-a' };
    expect(() => ensureMayAccessWorkflow(passedOn, lead)).not.toThrow();
    expect(mayViewWorkflowReason(passedOn, lead, holding)).toBe(false);
    const subject = { ...lead, id: 'u1', role: Role.EMPLOYEE };
    expect(() => ensureMayAccessWorkflow(passedOn, subject)).not.toThrow();
    expect(mayViewWorkflowReason(passedOn, subject, holding)).toBe(true);
    expect(() => ensureMayAccessWorkflow(passedOn, { ...lead, id: 'u9' })).toThrow();
  });
});
