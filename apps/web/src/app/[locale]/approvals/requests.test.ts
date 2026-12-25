import { expect, it } from 'vitest';
import type { WorkflowInboxItem } from '@cueq/contracts';
import { createTranslator } from 'next-intl';
import messages from '../../../messages/de.json';
import { ApiRequestError } from '../../../platform/http/api-client';
import { handOverChoices, handOverPath, isOutOfDate } from './decision-logic';
import { inboxPath, requestScopes } from './request-scopes';
import {
  formatPeriod,
  requestFacts,
  requestLine,
  requestStations,
  type TranslationFn,
} from './request-text';

const translator = (namespace: string) =>
  createTranslator({ locale: 'de', messages, namespace: namespace as never }) as TranslationFn;
const t = translator('pages.approvals');
const kind = translator('app.status');

const item = (over: Partial<WorkflowInboxItem>): WorkflowInboxItem => ({
  id: 'c000000000000000000000001',
  type: 'LEAVE_REQUEST',
  status: 'PENDING',
  requesterId: 'c000000000000000000000002',
  assignmentId: null,
  approverId: 'c000000000000000000000003',
  entityType: 'Absence',
  entityId: 'c000000000000000000000004',
  reason: null,
  escalationLevel: 0,
  decidedAt: null,
  createdAt: '2026-03-02T09:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  dueAt: '2026-03-04T09:00:00.000Z',
  isOverdue: false,
  availableActions: [],
  requesterName: 'Eva Muster',
  subjectName: 'Eva Muster',
  approverName: 'Lea Leitung',
  facts: {
    type: 'LEAVE_REQUEST',
    absenceType: 'ANNUAL_LEAVE',
    startDate: '2026-04-07',
    endDate: '2026-04-10',
    days: 4,
    takesDaysBack: null,
  },
  history: [
    {
      step: 'SUBMITTED',
      at: '2026-03-02T09:00:00.000Z',
      personId: null,
      personName: 'Eva Muster',
    },
  ],
  ...over,
});

it('tells a forgotten booking from a correction', () => {
  const booking = (startTime: string) => ({
    startTime,
    endTime: '2026-03-05T11:00:00.000Z',
    timeTypeCode: 'WORK',
  });
  const facts = (before: ReturnType<typeof booking> | null) =>
    item({
      type: 'BOOKING_CORRECTION',
      facts: { type: 'BOOKING_CORRECTION', before, after: booking('2026-03-05T07:00:00.000Z') },
    });
  const missing = facts(null);
  expect(requestLine(t, kind, missing, 'de')).toMatch(/^Nachtrag, /u);
  expect(requestFacts(t, kind, missing, 'de')).toHaveLength(1);
  const corrected = facts(booking('2026-03-05T07:30:00.000Z'));
  expect(requestLine(t, kind, corrected, 'de')).toMatch(/^Korrektur, /u);
  expect(requestFacts(t, kind, corrected, 'de')).toHaveLength(2);
});

it('says in one line what is asked for', () => {
  expect(requestLine(t, kind, item({}), 'de')).toBe('Urlaub, 7.–10. April 2026');
  expect(
    requestLine(
      t,
      kind,
      item({
        type: 'OVERTIME_APPROVAL',
        facts: {
          type: 'OVERTIME_APPROVAL',
          periodStart: '2026-03-01T00:00:00.000Z',
          periodEnd: '2026-03-31T23:59:59.000Z',
          hours: 6.5,
          approvedHours: 0,
        },
      }),
      'de',
    ),
  ).toBe('6:30 Stunden Mehrarbeit, März 2026');
  expect(requestLine(t, kind, item({ facts: null }), 'de')).toBe('Abwesenheit');
});

it('names a month only when the period is one', () => {
  // The same March, once in UTC days and once from midnight to midnight in Berlin.
  expect(formatPeriod('2026-03-01T00:00:00.000Z', '2026-03-31T23:59:59.000Z', 'de')).toBe(
    'März 2026',
  );
  expect(formatPeriod('2026-02-28T23:00:00.000Z', '2026-03-31T22:00:00.000Z', 'de')).toBe(
    'März 2026',
  );
  expect(formatPeriod('2026-03-02T00:00:00.000Z', '2026-03-08T00:00:00.000Z', 'de')).toBe(
    '2.–8. März 2026',
  );
});

it('ends the way of an open request at whoever has to act now', () => {
  const stations = requestStations(t, item({}), 'de');
  expect(stations.map((station) => station.state)).toEqual(['done', 'current']);
  expect(stations[1]).toMatchObject({
    title: 'Wartet auf Lea Leitung',
    detail: 'bis 4. März 2026',
  });
  expect(requestStations(t, item({ approverName: null }), 'de')[1]?.title).toBe(
    'Wartet auf die Personalstelle',
  );
  expect(requestStations(t, item({ status: 'APPROVED' }), 'de')).toHaveLength(1);
});

it('shows no code, id or timestamp in the facts', () => {
  const swap = item({
    type: 'SHIFT_SWAP',
    facts: {
      type: 'SHIFT_SWAP',
      shift: {
        startTime: '2026-03-10T21:00:00.000Z',
        endTime: '2026-03-11T05:00:00.000Z',
        shiftType: 'NIGHT',
      },
      from: { id: 'c1', name: 'Eva Muster' },
      to: { id: 'c2', name: null },
    },
  });
  const shown = requestFacts(t, kind, swap, 'de')
    .map((fact) => fact.join(' '))
    .join('\n');
  expect(shown).toContain('10. März 2026, 22:00–11. März 2026, 06:00');
  expect(shown).not.toMatch(/NIGHT|c1|c2|T\d\d:/u);
});

it('gives employees their own requests and filters only the full list', () => {
  expect(requestScopes({ role: 'EMPLOYEE', supervises: false })).toEqual(['MINE']);
  expect(requestScopes({ role: 'EMPLOYEE', supervises: true })).toEqual(['ASSIGNED', 'MINE']);
  expect(requestScopes({ role: 'TEAM_LEAD', supervises: false })[0]).toBe('ASSIGNED');
  const filter = { type: 'SHIFT_SWAP', status: '', overdueOnly: true };
  expect(inboxPath('MINE', filter)).toBe('/v1/workflows/inbox?scope=MINE');
  expect(inboxPath('ALL', filter)).toBe(
    '/v1/workflows/inbox?scope=ALL&type=SHIFT_SWAP&overdueOnly=true',
  );
});

it('offers to hand over only to somebody who may take the request', () => {
  const people = ['me', 'asks', 'concerned', 'takes', 'free'].map((id) => ({ id, name: id }));
  const request = {
    requesterId: 'asks',
    subjectPersonId: 'concerned',
    facts: {
      type: 'SHIFT_SWAP' as const,
      shift: null,
      from: { id: 'concerned', name: null },
      to: { id: 'takes', name: null },
    },
  };
  expect(handOverChoices(people, request, 'me').map((one) => one.id)).toEqual(['free']);
  // HR passing on what waits for somebody else asks for that person's substitutes.
  expect(handOverPath(item({}), 'me')).toBe(
    '/v1/workflows/delegations/candidates?delegatorId=c000000000000000000000003&workflowType=LEAVE_REQUEST',
  );
  expect(handOverPath(item({ approverId: null }), 'me')).toContain('delegatorId=me&');
});

it('reads a request again only when the screen is out of date', () => {
  expect(isOutOfDate(new ApiRequestError(409, 'Already decided.', null))).toBe(true);
  expect(isOutOfDate(new ApiRequestError(400, 'No.', null))).toBe(false);
  expect(isOutOfDate(new Error('offline'))).toBe(false);
});
