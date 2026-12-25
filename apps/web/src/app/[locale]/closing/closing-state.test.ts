import { describe, expect, it } from 'vitest';
import type { ClosingPeriod } from '@cueq/contracts';
import {
  approvedCorrection,
  isYourTurn,
  nextStep,
  openFormats,
  sideActions,
  stationsOf,
  stationState,
} from './closing-state';

const unit = 'c000000000000000000000001';
const hr = { id: 'hr', role: 'HR' } as const;
const lead = { id: 'lead', role: 'TEAM_LEAD' } as const;
const period = (values: Partial<ClosingPeriod>) => ({
  organizationUnitId: unit,
  status: 'REVIEW' as const,
  exportRuns: [],
  corrections: [],
  ...values,
});
const signed = { leadApprovedAt: '2026-03-04T08:00:00.000Z', leadApprovedById: 'lead' };
const run = { id: 'r' } as ClosingPeriod['exportRuns'][number];
const correction = (status: string) => [{ status }] as ClosingPeriod['corrections'];

describe('the next step', () => {
  it.each([
    [{ status: 'OPEN' }, 'waitForCutoff', 'waitForCutoff'],
    [{ status: 'OPEN', reopenedAt: '2026-03-05T08:00:00.000Z' }, 'startReview', 'waitForHrStart'],
    [{}, 'signInstead', 'sign'],
    [signed, 'approve', 'waitForHr'],
    [{ ...signed, status: 'APPROVED' }, 'export', 'waitForExport'],
    [{ ...signed, status: 'EXPORTED' }, 'exported', 'exported'],
  ] as const)('%o is %s for HR and %s for the team lead', (values, forHr, forLead) => {
    expect(nextStep(period(values), hr, false)).toBe(forHr);
    expect(nextStep(period(values), lead, false)).toBe(forLead);
  });

  it('needs a second person after HR signed in place of the lead', () => {
    expect(nextStep(period({ ...signed, leadApprovedById: 'hr' }), hr, false)).toBe('secondPerson');
  });

  it('lets HR approve a month of the whole university without a team lead', () => {
    const university = period({ organizationUnitId: null });
    expect(stationsOf(university)).toEqual(['book', 'hr', 'export']);
    expect(nextStep(university, hr, false)).toBe('approve');
  });

  it('offers no approval while checks run or errors are left', () => {
    expect(nextStep(period(signed), hr, null)).toBe('checking');
    expect(nextStep(period(signed), hr, true)).toBe('clearErrors');
  });

  it('is marked as one’s turn only for whoever regularly acts', () => {
    expect(isYourTurn(period({}), lead)).toBe(true);
    expect(isYourTurn(period({}), hr)).toBe(false);
    expect(isYourTurn(period({ status: 'OPEN' }), hr)).toBe(false);
  });
});

it('walks the stations', () => {
  const states = (values: Partial<ClosingPeriod>) =>
    stationsOf(period(values)).map((station) => stationState(period(values), station));
  expect(states({ status: 'OPEN' })).toEqual(['current', 'open', 'open', 'open']);
  expect(states(signed)).toEqual(['done', 'done', 'current', 'open']);
  expect(states({ ...signed, status: 'EXPORTED' })).toEqual(['done', 'done', 'done', 'done']);
});

describe('what else may be done', () => {
  it('withdraws or prepares an untouched month, and starts early only as admin', () => {
    expect(sideActions(period({ status: 'OPEN' }), hr)).toEqual(['prepare', 'withdraw']);
    const admin = { id: 'x', role: 'ADMIN' } as const;
    expect(sideActions(period({ status: 'OPEN' }), admin)).not.toContain('startEarly');
    expect(sideActions(period({ status: 'OPEN', earlyStartAllowed: true }), admin)).toContain(
      'startEarly',
    );
    expect(sideActions(period({ status: 'OPEN' }), lead)).toEqual([]);
  });

  it('never reopens a month that payroll already has', () => {
    expect(sideActions(period(signed), hr)).toContain('reopen');
    expect(sideActions(period({ ...signed, exportRuns: [run] }), hr)).not.toContain('reopen');
  });

  it('offers only the formats that have no valid file yet', () => {
    const current = (format: string) => ({ ...run, format, isCurrent: true });
    const exported = period({
      status: 'EXPORTED',
      exportRuns: [current('CSV_V3'), current('XML_V2')],
    });
    expect(openFormats(exported)).toEqual(['XML_V3', 'CSV_V2']);
    const all = ['CSV_V3', 'XML_V3', 'CSV_V2', 'XML_V2'].map(current);
    expect(sideActions(period({ status: 'EXPORTED', exportRuns: all }), hr)).not.toContain(
      'otherFormat',
    );
  });

  it('asks for one correction at a time and opens the records once it is approved', () => {
    const exported = { ...signed, status: 'EXPORTED' as const, exportRuns: [run] };
    expect(sideActions(period(exported), hr)).toEqual(['otherFormat', 'requestCorrection']);
    const waiting = period({ ...exported, corrections: correction('PENDING') });
    expect(sideActions(waiting, hr)).toEqual(['otherFormat']);
    expect(nextStep(waiting, hr, false)).toBe('correctionWaits');
    expect(approvedCorrection(period({ corrections: correction('APPROVED') }))).toBeDefined();
    expect(approvedCorrection(period({ corrections: correction('REJECTED') }))).toBeUndefined();
  });
});
