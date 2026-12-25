import { createElement } from 'react';
import { expect, it } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { dayEnd, downloadName, inputDay } from './document-logic';
import { DocumentTable } from './document-table';
import { VersionList } from './document-versions';
import DocumentsPage from './page';

it('keeps a day that was not changed and counts a chosen day to its end', () => {
  const stored = '2026-03-31T10:00:00.000Z';
  expect(inputDay(stored)).toBe('2026-03-31');
  expect(dayEnd('2026-03-31', stored)).toBe(stored);
  expect(dayEnd('2026-04-01', stored)).toBe('2026-04-01T21:59:00.000Z');
  expect(dayEnd('', stored)).toBeNull();
  expect(downloadName('Vertrag 1/2', 2, 'application/pdf')).toBe('Vertrag 1 2 v2.pdf');
});

it('lists documents and versions in words', () => {
  const markup = renderScreen(
    createElement(
      'div',
      null,
      createElement(DocumentTable, {
        selected: null,
        onSelect: () => {},
        documents: [
          {
            id: 'c00000000000000000000801',
            personId: 'c00000000000000000000802',
            personName: 'Ada Lovelace',
            assignmentId: 'c00000000000000000000803',
            assignmentLabel: 'Bibliothek',
            organizationUnitId: 'c00000000000000000000804',
            title: 'Arbeitsvertrag',
            expiresAt: null,
            retainUntil: '2030-12-31T22:59:00.000Z',
            createdById: 'c00000000000000000000805',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            withdrawnAt: '2026-02-01T00:00:00.000Z',
            withdrawnById: 'c00000000000000000000805',
            withdrawnReason: 'Falsche Person',
          },
        ],
      }),
      createElement(VersionList, {
        onDownload: () => {},
        versions: [
          {
            id: 'c00000000000000000000806',
            documentId: 'c00000000000000000000801',
            version: 1,
            checksum: 'a'.repeat(64),
            mimeType: 'application/pdf',
            sizeBytes: 320_000,
            createdAt: '2026-01-01T09:00:00.000Z',
            acknowledgedAt: null,
            subjectAcknowledgedAt: '2026-01-03T09:00:00.000Z',
          },
        ],
      }),
    ),
  );
  expectReadable(markup);
  expect(markup).toContain('Zurückgezogen');
  expect(markup).not.toContain('zur Kenntnis nehmen');
});

it('offers an employee no filing form', () => {
  const markup = renderScreen(createElement(DocumentsPage), { capabilities: ['documents.read'] });
  expect(markup).not.toContain('<form');
  expect(markup).not.toContain('<summary');
});
