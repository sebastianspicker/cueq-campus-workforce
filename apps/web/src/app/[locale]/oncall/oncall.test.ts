import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { OnCallRotation, UserProfile } from '@cueq/contracts';
import { expectReadable, OWN_ID, renderScreen } from '../../../shared/native-hr/screen-test';
import { CallOutList } from './call-outs';
import {
  callOutChanges,
  callOutDraft,
  callOutTimes,
  listPath,
  restAnswer,
  rotationChanges,
} from './oncall-model';
import { OnCall } from './oncall-screen';
import { RestResult } from './rest-check';
import { RotationList } from './rotations';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const rotation: OnCallRotation = {
  id: id(1),
  personId: id(2),
  assignmentId: id(3),
  organizationUnitId: id(4),
  startTime: '2099-03-02T07:00:00.000Z',
  endTime: '2099-03-09T07:00:00.000Z',
  rotationType: 'WEEKLY',
  note: null,
  firstName: 'Ada',
  lastName: 'Adler',
  organizationUnitName: 'Rechenzentrum',
};
const check = {
  personId: id(2),
  rotationId: null,
  minimumRestHours: 11,
  restHoursAfterDeployment: 5,
  compliant: false,
  violations: [],
};
const list = (manages: boolean, now = Date.parse('2099-01-01T00:00:00Z')) =>
  renderScreen(
    createElement(RotationList, {
      items: [rotation],
      empty: '',
      manages,
      now,
      onChanged: () => {},
    }),
    { role: manages ? 'SHIFT_PLANNER' : 'EMPLOYEE' },
  );
const screen = (role: UserProfile['role']) =>
  renderScreen(
    createElement(OnCall, {
      profile: { id: OWN_ID, role, organizationUnitId: id(4) } as UserProfile,
    }),
    { role },
  );

describe('on-call model', () => {
  it('sends only what changed in a rotation', () => {
    expect(
      rotationChanges(rotation, {
        startTime: rotation.startTime,
        endTime: rotation.endTime,
        rotationType: 'WEEKLY',
        note: 'Schlüssel beim Pförtner',
      }),
    ).toEqual({ note: 'Schlüssel beim Pförtner' });
  });

  it('reads Berlin times and carries a call-out over midnight', () => {
    expect(callOutTimes('2026-03-02', '23:30', '00:15')).toEqual({
      startTime: '2026-03-02T22:30:00.000Z',
      endTime: '2026-03-02T23:15:00.000Z',
      nextDay: true,
    });
    expect(callOutTimes('2026-03-02', '', '00:15')).toBeNull();
  });

  it('lists a unit or, without one, the own entries', () => {
    expect(listPath('rotations', 'u', { from: 'a' })).toBe(
      '/v1/oncall/rotations?organizationUnitId=u&from=a',
    );
    expect(listPath('deployments', null, {})).toBe('/v1/oncall/deployments');
    expect(listPath('deployments', null, { order: 'desc' })).toBe(
      '/v1/oncall/deployments?order=desc',
    );
  });

  it('names the earliest permitted start', () => {
    expect(restAnswer(check, '2026-03-03T06:00:00.000Z')).toEqual({
      kind: 'tooEarly',
      earliest: '2026-03-03T12:00:00.000Z',
    });
    expect(
      restAnswer({ ...check, compliant: true, restHoursAfterDeployment: 0 }, '2026-03-03T06:00Z'),
    ).toEqual({ kind: 'nothingBefore' });
  });
});

describe('on-call screen', () => {
  it('names who is on call and lets a planner change or withdraw what has not started', () => {
    const markup = list(true);
    expectReadable(markup);
    expect(markup).toContain('Adler, Ada');
    expect(markup).toContain('Wöchentlich');
    expect(markup).toContain('2. März 2099, 08:00');
    expect(markup).toContain('Zurückziehen');
    expect(markup).not.toContain('Einsatz erfassen');
  });

  it('offers a call-out, but no withdrawal, once the duty has started', () => {
    const markup = list(true, Date.parse('2099-03-03T00:00:00Z'));
    expect(markup).toContain('Einsatz erfassen');
    expect(markup).not.toContain('Zurückziehen');
  });

  it('gives an employee no planning button or form, and says where to record a call-out', () => {
    expect(list(false)).not.toContain('<button');
    const markup = screen('EMPLOYEE');
    expectReadable(markup);
    expect(markup).toContain('Einsatz erfassen');
    expect(markup).not.toContain('Rufbereitschaft planen');
    expect(markup).not.toContain('<select');
    expect(screen('SHIFT_PLANNER')).toContain('Rufbereitschaft planen');
  });

  it('lets an employee record a call-out once the duty has started, and nothing else', () => {
    const markup = list(false, Date.parse('2099-03-03T00:00:00Z'));
    expect(markup).toContain('Einsatz erfassen');
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  it('offers to correct and remove a call-out', () => {
    const call = {
      id: id(5),
      rotationId: id(1),
      personId: id(2),
      assignmentId: id(3),
      startTime: '2026-03-02T22:30:00.000Z',
      endTime: '2026-03-02T23:15:00.000Z',
      remote: true,
      firstName: 'Ada',
      lastName: 'Adler',
    };
    const markup = renderScreen(
      createElement(CallOutList, { items: [call], onChanged: () => {} }),
      { role: 'EMPLOYEE' },
    );
    expectReadable(markup);
    expect(markup).toContain('Ändern: Adler, Ada');
    expect(markup).toContain('Entfernen: Adler, Ada');

    // Untouched times are not sent again.
    const draft = callOutDraft(call);
    expect(draft).toMatchObject({ day: '2026-03-02', start: '23:30', end: '00:15' });
    expect(callOutChanges(call, draft, 'Entered wrongly.')).not.toHaveProperty('startTime');
    expect(callOutChanges(call, { ...draft, end: '00:45' }, 'Entered wrongly.')).toMatchObject({
      endTime: '2026-03-02T23:45:00.000Z',
    });
  });

  it('shows call-outs and the rest answer in words', () => {
    const markup = renderScreen(
      createElement(
        'div',
        null,
        createElement(CallOutList, {
          onChanged: () => {},
          items: [
            {
              id: id(5),
              rotationId: id(1),
              personId: id(2),
              assignmentId: id(3),
              startTime: '2026-03-02T22:30:00.000Z',
              endTime: '2026-03-02T23:15:00.000Z',
              remote: true,
              firstName: 'Ada',
              lastName: 'Adler',
            },
          ],
        }),
        createElement(RestResult, { check, start: '2026-03-03T06:00:00.000Z' }),
      ),
    );
    expectReadable(markup);
    expect(markup).toContain('Aus der Ferne');
    expect(markup).toContain('Frühester erlaubter Beginn: 3. März 2026, 13:00');
  });
});
