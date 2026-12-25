import { createElement } from 'react';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { PlanVsActualSlot, RosterDetail } from '@cueq/contracts';
import messages from '../../../messages/de.json';
import { expectReadable, OWN_ID, renderScreen } from '../../../shared/native-hr/screen-test';
import { ShiftDays } from './my-shifts';
import { RosterBody } from './roster-detail';
import {
  canWrite,
  deviations,
  monthRange,
  newPeriod,
  periodDays,
  problemCount,
  problemsByShift,
  shiftChanges,
  shiftName,
  type TranslationFn,
} from './roster-model';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const t = createTranslator({
  locale: 'de',
  messages,
  namespace: 'pages.roster' as never,
}) as unknown as TranslationFn;

const shift = {
  id: id(2),
  rosterId: id(1),
  startTime: '2099-03-02T05:00:00.000Z',
  endTime: '2099-03-02T13:00:00.000Z',
  shiftType: 'EARLY',
  minStaffing: 2,
  assignments: [
    {
      id: id(3),
      personId: id(4),
      assignmentId: id(5),
      firstName: 'Ada',
      lastName: 'Adler',
      absent: true,
    },
  ],
};
const roster: RosterDetail = {
  id: id(1),
  organizationUnitId: id(6),
  organizationUnitName: 'Bibliothek',
  periodStart: '2099-03-01T23:00:00.000Z',
  periodEnd: '2099-03-08T23:00:00.000Z',
  status: 'DRAFT',
  publishedAt: null,
  shifts: [shift],
  members: [
    { id: id(4), firstName: 'Ada', lastName: 'Adler', role: 'EMPLOYEE' },
    { id: id(7), firstName: 'Ben', lastName: 'Berg', role: 'EMPLOYEE' },
  ],
};
const body = (writable: boolean, over: Partial<RosterDetail> = {}) =>
  renderScreen(
    createElement(RosterBody, {
      roster: { ...roster, ...over },
      writable,
      onChanged: () => {},
      onDeleted: () => {},
    }),
    { role: writable ? 'SHIFT_PLANNER' : 'TEAM_LEAD' },
  );

describe('roster model', () => {
  it('asks for the rosters of one month only, however midnight was stored', () => {
    const { from, to } = monthRange('2026-03');
    expect([from, to]).toEqual(['2026-03-01T00:00:00.000Z', '2026-03-31T22:00:00.000Z']);
    // April, planned from a Berlin midnight on; February, stored up to a UTC midnight.
    expect(newPeriod('2026-04-01', '2026-04-30').periodStart < to).toBe(false);
    expect('2026-03-01T00:00:00.000Z' > from).toBe(false);
  });

  it('stores Berlin midnights and shows the last day that counts', () => {
    const period = newPeriod('2026-03-28', '2026-03-29');
    expect(period).toEqual({
      problem: null,
      periodStart: '2026-03-27T23:00:00.000Z',
      periodEnd: '2026-03-29T22:00:00.000Z',
    });
    expect(periodDays(period)).toEqual({ first: '2026-03-28', last: '2026-03-29' });
    expect(
      periodDays({ periodStart: '2026-03-01T00:00:00Z', periodEnd: '2026-04-01T00:00:00Z' }),
    ).toEqual({ first: '2026-03-01', last: '2026-03-31' });
  });

  it('refuses a reversed or overlong period and stays within the limit over the clock change', () => {
    expect(newPeriod('2026-03-02', '2026-03-01').problem).toBe('order');
    expect(newPeriod('2026-01-01', '2026-04-04').problem).toBe('tooLong');
    const autumn = newPeriod('2026-09-01', '2026-12-02');
    expect(autumn.problem).toBeNull();
    expect(Date.parse(autumn.periodEnd) - Date.parse(autumn.periodStart)).toBe(93 * 86_400_000);
  });

  it('lets planners write in their own unit only', () => {
    expect(canWrite('SHIFT_PLANNER', 'a', 'a')).toBe(true);
    expect(canWrite('SHIFT_PLANNER', 'a', 'b')).toBe(false);
    expect(canWrite('TEAM_LEAD', 'a', 'a')).toBe(false);
    expect(canWrite('HR', 'a', 'b')).toBe(true);
  });

  it('puts a publish conflict at its shift with the name', () => {
    const found = problemsByShift([shift], [{ kind: 'ABSENCE_CONFLICT', id: id(3) }]);
    expect(found.get(shift.id)).toEqual([{ name: 'Adler, Ada', kind: 'ABSENCE_CONFLICT' }]);
  });

  it('counts the problems that are left, not those of the refused attempt', () => {
    const conflicts = [
      { kind: 'ABSENCE_CONFLICT', id: id(3) },
      { kind: 'SHIFT_OVERLAP', id: id(8) },
    ];
    // The second assignment has been removed since publishing was refused.
    expect(problemCount(problemsByShift([shift], conflicts))).toBe(1);
  });

  it('sends only what changed in a shift', () => {
    expect(
      shiftChanges(shift, {
        startTime: shift.startTime,
        endTime: shift.endTime,
        shiftType: 'EARLY',
        minStaffing: 3,
      }),
    ).toEqual({ minStaffing: 3 });
  });

  it('compares only shifts that have ended', () => {
    const slot = { endTime: '2026-03-02T13:00:00Z', plannedHeadcount: 2, actualHeadcount: 1 };
    const result = deviations(
      [slot, { ...slot, endTime: '2099-01-01T00:00:00Z' }] as PlanVsActualSlot[],
      Date.parse('2026-06-01T00:00:00Z'),
    );
    expect([result.ended, result.gaps.length, result.over.length]).toEqual([1, 1, 0]);
  });

  it('names known shift types and keeps what was typed otherwise', () => {
    expect(shiftName(t, 'NIGHT')).toBe('Nachtschicht');
    expect(shiftName(t, 'Ausleihe')).toBe('Ausleihe');
  });
});

describe('roster screen', () => {
  it('shows a planner staffing, absences, idle people and the forms, without ids', () => {
    const markup = body(true);
    expectReadable(markup);
    expect(markup).toContain('1 von mindestens 2 eingeteilt');
    expect(markup).toContain('abwesend');
    expect(markup).toContain('Berg, Ben');
    expect(markup).toContain('Schicht hinzufügen');
    expect(markup).toContain('1 Schicht ist unterbesetzt.');
    expect(markup).not.toContain('Begründung der Änderung');
  });

  it('asks for a reason once the roster is published', () => {
    expect(body(true, { status: 'PUBLISHED' })).toContain('Begründung der Änderung');
  });

  it('offers a reader no form', () => {
    const markup = body(false);
    expectReadable(markup);
    expect(markup).not.toContain('<form');
    expect(markup).not.toContain('<select');
    expect(markup).not.toContain('Veröffentlichen');
  });

  it('lists own shifts by day with a swap for each coming one', () => {
    const markup = renderScreen(
      createElement(ShiftDays, {
        personId: OWN_ID,
        onDone: () => {},
        shifts: [
          {
            shiftId: shift.id,
            rosterId: id(1),
            assignmentId: id(5),
            organizationUnitId: id(6),
            organizationUnitName: 'Bibliothek',
            startTime: shift.startTime,
            endTime: shift.endTime,
            shiftType: shift.shiftType,
          },
        ],
      }),
    );
    expectReadable(markup);
    expect(markup).toContain('Montag, 2. März');
    expect(markup).toContain('06:00–14:00');
    expect(markup).toContain('Tauschen: Frühschicht');
  });
});
