import { createElement } from 'react';
import { expect, it } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { readCsv } from './csv-preview';
import { DefaultRightList } from './default-rights';
import { emptyGrant, grantPayload, grantState } from './grant-logic';
import { GrantTable } from './grant-table';
import HrAdminPage from './page';
import { SourceList } from './sources';
import { RecordConflictList } from './record-conflicts';
import { CsvTable } from './source-csv';
import { OutboundTable } from './source-tables';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const text = (value: string) => new TextEncoder().encode(value).buffer as ArrayBuffer;

it('refuses a file that is not UTF-8 and reads quoted cells', () => {
  expect(readCsv(bytes(0x4d, 0xfc, 0x6c))).toBe('encoding');
  expect(readCsv(text('personId,revision\n1,2\n'))).toBe('format');
  const read = readCsv(
    text(
      'personId,externalRecordId,expectedSourceRevision,revision,address\r\np,e,,1,"A ""B"", 1"\r\n',
    ),
  );
  expect(typeof read === 'string' ? read : read.rows).toEqual([['p', 'e', '', '1', 'A "B", 1']]);
});

it('builds a grant for whole Berlin days and a target only where the scope has one', () => {
  const draft = {
    ...emptyGrant,
    granteeId: 'c00000000000000000000901',
    capability: 'documents.read',
    scope: 'GLOBAL',
    targetId: 'left over',
    from: '2026-07-01',
    to: '2026-07-31',
    reason: 'Vertretung',
  };
  expect(grantPayload(draft)).toMatchObject({
    targetId: null,
    activeFrom: '2026-06-30T22:00:00.000Z',
    activeTo: '2026-07-31T21:59:00.000Z',
  });
  expect(grantPayload({ ...draft, scope: 'PERSON', targetId: '' })).toBeNull();
  const now = '2026-08-01T00:00:00.000Z';
  expect(grantState({ activeFrom: now, activeTo: now, revokedAt: null }, now)).toBe('expired');
  expect(grantState({ activeFrom: now, activeTo: null, revokedAt: now }, now)).toBe('revoked');
});

it('shows grants, rights and source changes by name', () => {
  const markup = renderScreen(
    createElement(
      'div',
      null,
      createElement(GrantTable, {
        onRevoke: () => {},
        grants: [
          {
            id: 'c00000000000000000000902',
            granteeId: 'c00000000000000000000903',
            granteeName: 'Ada Lovelace',
            capability: 'personnel.read',
            scope: 'ORGANIZATION',
            targetId: 'c00000000000000000000904',
            targetName: 'Pforte',
            activeFrom: '2026-01-01T00:00:00.000Z',
            activeTo: null,
            grantedById: 'system:bootstrap',
            grantedByName: null,
            reason: 'Ersteinrichtung',
            revokedAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      createElement(DefaultRightList, { enabled: [], onChange: () => {} }),
      createElement(SourceList, {
        selected: null,
        onSelect: () => {},
        sources: [
          {
            id: 'c00000000000000000000908',
            code: 'hr',
            name: 'Personalsystem',
            ownershipProfile: { phone: 'SOURCE' },
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      createElement(OutboundTable, {
        changes: [
          {
            id: 'c00000000000000000000905',
            requestId: 'c00000000000000000000906',
            sourceSystemId: 'c00000000000000000000907',
            status: 'CONFLICT',
            acknowledgedRevision: null,
            acknowledgedAt: null,
            createdAt: '2026-01-05T00:00:00.000Z',
            request: {
              personId: 'c00000000000000000000903',
              personName: 'Ada Lovelace',
              fieldKey: 'phone',
              requestedValue: null,
              expectedRevision: 1,
            },
          },
        ],
      }),
      createElement(CsvTable, {
        preview: { csv: '', headers: ['personId', 'revision'], rows: [['secret', '7']] },
      }),
    ),
  );
  expectReadable(markup);
  expect(markup).toContain('Pforte');
  expect(markup).not.toContain('secret');
});

it('offers nothing to a person without the rights', () => {
  const markup = renderScreen(createElement(HrAdminPage));
  expect(markup).not.toContain('<form');
  expect(markup).not.toContain('<summary');
});

it('names each record of a refused batch with its reason', () => {
  const conflict = { currentRevision: 'rev-7', message: 'Source revision conflict.' };
  const markup = renderScreen(
    createElement(RecordConflictList, {
      conflicts: [
        { ...conflict, externalRecordId: 'P-1', code: 'STALE_SOURCE_REVISION' },
        { ...conflict, externalRecordId: 'P-2', code: 'PERSON_ALREADY_BOUND' },
      ],
    }),
  );

  expect(markup).toContain('Datensatz P-1');
  expect(markup).toContain('rev-7');
  expect(markup).toContain('Datensatz P-2: Die Person ist in dieser Quelle schon');
});
