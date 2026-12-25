import { describe, expect, it } from 'vitest';
import { applyCutoffLock, generateClosingChecklist } from './index.js';

const greenChecklistInput = {
  missingBookings: 0,
  bookingGaps: 0,
  openCorrectionRequests: 0,
  openLeaveRequests: 0,
  ruleViolations: 0,
  rosterMismatches: 0,
  balanceAnomalies: 0,
};

describe('monthly closing rules through the public domain API', () => {
  it('reports a resolved, information-only checklist when every check is clear', () => {
    const checklist = generateClosingChecklist(greenChecklistInput);

    expect(checklist.hasErrors).toBe(false);
    expect(checklist.items).toHaveLength(15);
    expect(checklist.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'MISSING_BOOKINGS', severity: 'INFO', status: 'RESOLVED' }),
        expect.objectContaining({
          code: 'RULE_VIOLATIONS',
          details: '0 unresolved policy violations',
        }),
      ]),
    );
  });

  it('shows weeks above the weekly limit as a warning that does not block', () => {
    const checklist = generateClosingChecklist({ ...greenChecklistInput, workingTimeWarnings: 2 });

    expect(checklist.hasErrors).toBe(false);
    expect(checklist.items).toContainEqual(
      expect.objectContaining({
        code: 'WORKING_TIME_WARNINGS',
        severity: 'WARNING',
        status: 'OPEN',
      }),
    );
  });

  it('warns about overtime nobody has decided, without blocking', () => {
    const checklist = generateClosingChecklist({ ...greenChecklistInput, openOvertimeRequests: 1 });
    expect(checklist.hasErrors).toBe(false);
    expect(checklist.items).toContainEqual(
      expect.objectContaining({ code: 'OPEN_OVERTIME', severity: 'WARNING', status: 'OPEN' }),
    );
  });

  it('classifies default-error checks differently from warnings and pluralizes details', () => {
    const checklist = generateClosingChecklist({
      ...greenChecklistInput,
      missingBookings: 1,
      bookingGaps: 2,
      openCorrectionRequests: 1,
      openLeaveRequests: 1,
      ruleViolations: 1,
      rosterMismatches: 1,
      balanceAnomalies: 1,
    });

    expect(checklist.hasErrors).toBe(true);
    expect(checklist.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'MISSING_BOOKINGS', severity: 'ERROR', status: 'OPEN' }),
        expect.objectContaining({ code: 'OPEN_CORRECTIONS', severity: 'ERROR' }),
        expect.objectContaining({ code: 'BOOKING_GAPS', severity: 'WARNING' }),
        expect.objectContaining({
          code: 'RULE_VIOLATIONS',
          details: '1 unresolved policy violation',
        }),
      ]),
    );
  });

  it('blocks closing when an appointment has missing account coverage', () => {
    const checklist = generateClosingChecklist({ ...greenChecklistInput, missingTimeAccounts: 1 });
    expect(checklist.hasErrors).toBe(true);
    expect(checklist.items).toContainEqual(
      expect.objectContaining({ code: 'MISSING_TIME_ACCOUNTS', severity: 'ERROR', status: 'OPEN' }),
    );
  });

  it('points out work on days of approved leave without blocking the month', () => {
    const checklist = generateClosingChecklist({ ...greenChecklistInput, leaveDaysWorked: 2 });
    expect(checklist.hasErrors).toBe(false);
    expect(checklist.items).toContainEqual(
      expect.objectContaining({ code: 'WORK_DURING_LEAVE', count: 2, severity: 'WARNING' }),
    );
  });

  it('attaches findings only to items that have a non-empty list', () => {
    const finding = { reason: 'NO_ACCOUNT', message: 'No time account.', personId: 'person-1' };
    const checklist = generateClosingChecklist(
      { ...greenChecklistInput, missingTimeAccounts: 1 },
      { MISSING_TIME_ACCOUNTS: [finding], MISSING_BOOKINGS: [] },
    );

    expect(checklist.items.find((item) => item.code === 'MISSING_TIME_ACCOUNTS')?.findings).toEqual(
      [finding],
    );
    expect(checklist.items.filter((item) => 'findings' in item)).toHaveLength(1);
    expect(generateClosingChecklist(greenChecklistInput).items.some((i) => 'findings' in i)).toBe(
      false,
    );
  });

  it.each([
    [
      'advances an open period to review',
      'OPEN',
      'ADVANCE_TO_REVIEW',
      'EMPLOYEE',
      false,
      'REVIEW',
      undefined,
    ],
    [
      'blocks approval with checklist errors',
      'REVIEW',
      'APPROVE',
      'HR',
      true,
      'REVIEW',
      'CHECKLIST_NOT_GREEN',
    ],
    ['approves a green review', 'REVIEW', 'APPROVE', 'HR', false, 'APPROVED', undefined],
    ['exports an approved period', 'APPROVED', 'EXPORT', 'ADMIN', false, 'EXPORTED', undefined],
    [
      'rejects export from review',
      'REVIEW',
      'EXPORT',
      'ADMIN',
      false,
      'REVIEW',
      'INVALID_CLOSING_TRANSITION',
    ],
    [
      'requires HR to reopen',
      'APPROVED',
      'REOPEN',
      'TEAM_LEAD',
      false,
      'APPROVED',
      'ROLE_FORBIDDEN',
    ],
    ['allows admin to reopen', 'APPROVED', 'REOPEN', 'ADMIN', false, 'OPEN', undefined],
    [
      'requires HR-like roles for post-close corrections',
      'EXPORTED',
      'POST_CLOSE_CORRECTION',
      'EMPLOYEE',
      false,
      'EXPORTED',
      'ROLE_FORBIDDEN',
    ],
    [
      'returns exported corrections to review for HR',
      'EXPORTED',
      'POST_CLOSE_CORRECTION',
      'HR',
      false,
      'REVIEW',
      undefined,
    ],
  ] as const)(
    '%s',
    (_name, currentStatus, action, actorRole, checklistHasErrors, nextStatus, violationCode) => {
      const result = applyCutoffLock({ currentStatus, action, actorRole, checklistHasErrors });

      expect(result.nextStatus).toBe(nextStatus);
      expect(result.violations.map((violation) => violation.code)).toEqual(
        violationCode ? [violationCode] : [],
      );
    },
  );

  it('rejects an unrecognized runtime action without changing state', () => {
    const result = applyCutoffLock({
      currentStatus: 'OPEN',
      action: 'ARCHIVE' as never,
      actorRole: 'ADMIN',
      checklistHasErrors: false,
    });

    expect(result.nextStatus).toBe('OPEN');
    expect(result.violations[0]?.code).toBe('UNSUPPORTED_ACTION');
  });
});
