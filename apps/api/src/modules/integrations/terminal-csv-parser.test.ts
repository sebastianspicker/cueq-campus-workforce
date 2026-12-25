import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseHoneywellCsv } from './terminal-csv-parser.js';

describe('Honeywell terminal CSV protocol', () => {
  it('retains valid records, reports malformed rows, and rejects an incomplete protocol header', () => {
    const csv = [
      'personId,timeTypeCode,startTime,endTime,note',
      'c123456789012345678901234,WORK,2026-08-04T08:00:00.000Z,2026-08-04T10:00:00.000Z,arrival',
      'not-a-cuid,WORK,2026-08-04T10:00:00.000Z,2026-08-04T09:00:00.000Z,invalid',
    ].join('\n');

    expect(parseHoneywellCsv(csv)).toMatchObject({
      rawRows: 2,
      validRows: 1,
      malformedRows: 1,
      malformedRowDetails: [{ line: 3, field: 'personId' }],
      records: [{ personId: 'c123456789012345678901234', note: 'arrival' }],
    });
    expect(() =>
      parseHoneywellCsv('personId,startTime\nc123456789012345678901234,2026-08-04T08:00:00.000Z'),
    ).toThrow(BadRequestException);
  });

  it('accepts an optional appointment column', () => {
    const csv = [
      'personId,assignmentId,timeTypeCode,startTime',
      'c123456789012345678901234,c123456789012345678901235,WORK,2026-08-04T08:00:00.000Z',
    ].join('\n');

    expect(parseHoneywellCsv(csv).records).toEqual([
      expect.objectContaining({ assignmentId: 'c123456789012345678901235' }),
    ]);
  });

  it('normalizes UTC offsets to UTC instants', () => {
    const csv = [
      'personId,timeTypeCode,startTime',
      'c123456789012345678901234,WORK,2026-08-04T08:00:00+01:00',
    ].join('\n');

    expect(parseHoneywellCsv(csv).records[0]?.startTime).toBe('2026-08-04T07:00:00.000Z');
  });

  it('rejects a file whose data rows are all invalid', () => {
    const csv = ['personId,timeTypeCode,startTime', 'not-a-cuid,WORK,nonsense'].join('\n');

    expect(() => parseHoneywellCsv(csv)).toThrow(BadRequestException);
  });

  it('accepts staff numbers and reports a malformed row without its contents', () => {
    const csv = [
      'personExternalId,timeTypeCode,startTime,endTime',
      'E17,WORK,2026-08-04T08:00:00.000Z,2026-08-04T10:00:00.000Z',
      'E18,WORK,2026-08-04T08:00:00.000Z,secret-text',
    ].join('\n');

    const parsed = parseHoneywellCsv(csv);
    expect(parsed.records).toEqual([expect.objectContaining({ personExternalId: 'E17' })]);
    expect(parsed.malformedRowDetails).toEqual([
      { line: 3, field: 'endTime', message: expect.any(String) },
    ]);
    expect(JSON.stringify(parsed.malformedRowDetails)).not.toMatch(/secret-text|E18/u);
  });

  it('rejects a file whose notes contain stray quotes', () => {
    const row = (day: number, note: string) =>
      `c123456789012345678901234,WORK,2026-08-0${day}T08:00:00.000Z,${note}`;
    const csv = [
      'personId,timeTypeCode,startTime,note',
      row(3, '5" pipe'),
      row(4, 'ok'),
      row(5, '6" pipe'),
    ].join('\n');

    expect(() => parseHoneywellCsv(csv)).toThrow(/unexpected quote in line 2/iu);
  });
});
