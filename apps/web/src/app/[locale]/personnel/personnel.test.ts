import { createElement } from 'react';
import { expect, it } from 'vitest';
import { exclusiveEnd, lastDay } from '../../../shared/time/days';
import { OWN_ID, expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import PersonnelPage from './page';
import { DirectoryList } from './personnel-directory';
import { ChangeTable, type NamedChange } from './profile-changes';
import { changePayload } from './profile-request';
import { ProfileValues } from './profile-values';
import { RelationshipList } from './relationships';

const profile = {
  id: OWN_ID,
  firstName: 'Ada',
  lastName: 'Lovelace',
  fields: [
    {
      key: 'phone' as const,
      value: '0221 1234',
      ownerSystemId: 'c00000000000000000000009',
      revision: 3,
      sourceRevision: null,
      updatedAt: '2026-01-02T10:00:00.000Z',
    },
  ],
};

it('sends null to remove a value and the revision that was read', () => {
  expect(changePayload(profile, 'phone', 'ignored', true).data).toEqual({
    fieldKey: 'phone',
    requestedValue: null,
    expectedRevision: 3,
  });
  expect(changePayload(profile, 'address', 'Weg 1', false).data?.expectedRevision).toBe(0);
  expect(changePayload(profile, 'lastName', '', true).success).toBe(false);
});

it('shows the last day that counts for an exclusive end', () => {
  expect(exclusiveEnd('2026-02-28')).toBe('2026-03-01T00:00:00.000Z');
  expect(lastDay('2026-03-01T00:00:00.000Z')).toBe('2026-02-28');
});

it('shows records in words, without ids or timestamps', () => {
  const change: NamedChange = {
    id: 'c00000000000000000000002',
    personId: OWN_ID,
    personName: 'Ada Lovelace',
    fieldKey: 'phone',
    requestedValue: null,
    expectedRevision: 3,
    ownerSystemId: null,
    status: 'PENDING_APPROVAL',
    reviewerId: null,
    reviewedAt: null,
    resolvedAt: null,
    reason: null,
    createdAt: '2026-03-02T09:00:00.000Z',
    updatedAt: '2026-03-02T09:00:00.000Z',
  };
  const markup = renderScreen(
    createElement(
      'div',
      null,
      createElement(DirectoryList, {
        people: [
          { id: OWN_ID, firstName: 'Ada', lastName: 'Lovelace', createdAt: change.createdAt },
        ],
        ownId: OWN_ID,
        selected: 'me',
        onSelect: () => {},
      }),
      createElement(ProfileValues, { profile }),
      createElement(ChangeTable, { items: [change], reviewable: () => true, onReview: () => {} }),
      createElement(RelationshipList, {
        items: [
          {
            id: 'c00000000000000000000003',
            subjectPersonId: OWN_ID,
            relatedPersonId: 'c00000000000000000000004',
            relatedPersonName: 'Grace Hopper',
            kind: 'MENTOR',
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            effectiveTo: '2026-02-01T00:00:00.000Z',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
    ),
  );
  expectReadable(markup);
  expect(markup).toContain('31. Januar 2026');
  expect(markup).toContain('Nicht hinterlegt');
});

it('offers no directory or decision without the rights for them', () => {
  const markup = renderScreen(createElement(PersonnelPage));
  expect(markup).toContain('Personaldaten');
  expect(markup).not.toContain('<form');
});
