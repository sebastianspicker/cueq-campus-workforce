import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { personnelCsvPayload } from './personnel-csv.js';

const header = 'personId,externalRecordId,expectedSourceRevision,revision';
const row = 'c123456789012345678901234,record-1,,2';

describe('personnel reconciliation CSV', () => {
  it('reads rows whose cell count matches the header', () => {
    expect(personnelCsvPayload(`${header}\n${row}`)).toMatchObject({
      records: [{ externalRecordId: 'record-1', expectedSourceRevision: null, revision: '2' }],
    });
  });

  it('passes the reason and the line of a parse error on', () => {
    const parse = () => personnelCsvPayload(`${header}\n${row},surplus`);
    expect(parse).toThrow(BadRequestException);
    expect(parse).toThrow(/line 2 has 5 cells, expected 4/iu);
  });

  it('clears an optional value only with the explicit marker', () => {
    const columns = `${header},phone,address`;

    expect(personnelCsvPayload(`${columns}\n${row},#CLEAR,`).records[0]?.fields).toEqual({
      phone: null,
    });
    expect(() => personnelCsvPayload(`${header},lastName\n${row},#CLEAR`)).toThrow(
      BadRequestException,
    );
  });
});
