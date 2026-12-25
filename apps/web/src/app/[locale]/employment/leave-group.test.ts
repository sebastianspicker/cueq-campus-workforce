import { createElement } from 'react';
import { expect, it } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { EMPTY_GROUP, groupRequest } from './leave-group-draft';
import { LeaveGroupForm } from './leave-group-form';

it('asks for the rule in fields with units and for nothing the server notes', () => {
  const markup = renderScreen(createElement(LeaveGroupForm, { after: async () => {} }), {
    role: 'HR',
  });
  expectReadable(markup);
  expect(markup).toContain('Urlaubstage im Jahr');
  expect(markup).toContain('Wochenstunden bei Vollzeit');
  expect(markup).not.toContain('<textarea');
  expect(markup).not.toContain('Erstellt');
});

it('builds the request without id and author and with the deadline as month and day', () => {
  const draft = {
    ...EMPTY_GROUP,
    code: 'tvl',
    name: 'TV-L',
    carryOver: true,
    maxDays: '10',
    forfeitureDay: '31',
    forfeitureMonth: '3',
  };
  const { leavePolicy } = groupRequest(draft);
  expect(leavePolicy.carryOver).toEqual({
    enabled: true,
    maxDays: 10,
    forfeitureDeadline: '03-31',
  });
  expect(Object.keys(leavePolicy)).not.toContain('createdBy');
  expect(Object.keys(leavePolicy)).not.toContain('id');
});
