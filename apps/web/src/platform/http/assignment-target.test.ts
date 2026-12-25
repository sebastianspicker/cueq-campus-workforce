import { describe, expect, it } from 'vitest';
import { assignmentRequestTarget } from './assignment-target';

describe('assignmentRequestTarget', () => {
  it('sends the selected appointment with the team calendar', () => {
    const target = assignmentRequestTarget(
      '/v1/calendar/team?start=2027-01-01',
      undefined,
      'appointment-b',
      'person',
    );
    expect(target.path).toBe('/v1/calendar/team?start=2027-01-01&assignmentId=appointment-b');
  });

  it('files a missing booking for the selected appointment', () => {
    const body = JSON.stringify({ personId: 'person', timeTypeId: 'work' });
    const target = assignmentRequestTarget(
      '/v1/workflows/missing-bookings',
      { method: 'POST', body },
      'appointment-b',
      'person',
    );
    expect(target.path).toBe('/v1/workflows/missing-bookings');
    expect(JSON.parse(String(target.init?.body))).toMatchObject({ assignmentId: 'appointment-b' });
  });

  it('names the actor’s appointment for single requests only, not for rules about them', () => {
    const path = (route: string) =>
      assignmentRequestTarget(route, undefined, 'appointment-b', 'person').path;
    expect(path('/v1/workflows/w1')).toBe('/v1/workflows/w1?actorAssignmentId=appointment-b');
    expect(path('/v1/workflows/delegations')).toBe('/v1/workflows/delegations');
    expect(path('/v1/workflows/policies')).toBe('/v1/workflows/policies');
  });

  it('leaves the on-call lists of a unit whole', () => {
    for (const list of ['rotations', 'deployments']) {
      const path = `/v1/oncall/${list}?organizationUnitId=unit`;
      expect(assignmentRequestTarget(path, undefined, 'appointment-b', 'person').path).toBe(path);
    }
  });
});

describe('changes to a record that exists', () => {
  it('on call need no appointment of the person who makes them', () => {
    for (const path of ['/v1/oncall/deployments/d1', '/v1/oncall/rotations/r1']) {
      for (const method of ['PATCH', 'DELETE']) {
        expect(assignmentRequestTarget(path, { method }, null, 'person').path).toBe(path);
      }
    }
    const removal = '/v1/oncall/deployments/d1/remove';
    const init = { method: 'POST', body: JSON.stringify({ reason: 'Entered twice.' }) };
    expect(assignmentRequestTarget(removal, init, null, 'person')).toEqual({ path: removal, init });
  });

  it('need no appointment of the person who takes days out of an absence', () => {
    for (const action of ['remove-days', 'cancel']) {
      const path = `/v1/absences/a1/${action}`;
      const init = { method: 'POST', body: JSON.stringify({ from: '2026-07-01' }) };
      expect(assignmentRequestTarget(path, init, null, 'person')).toEqual({ path, init });
    }
  });
});
