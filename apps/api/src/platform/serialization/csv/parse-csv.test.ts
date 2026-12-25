import { describe, expect, it } from 'vitest';
import { parseCsvRecords } from './parse-csv.js';

describe('parseCsvRecords', () => {
  it('parses quoted commas and escaped quotes', () => {
    const csv = [
      'personId,timeTypeCode,startTime,note',
      'p1,WORK,2026-03-11T08:00:00.000Z,"first, second"',
      'p2,WORK,2026-03-11T09:00:00.000Z,"said ""hello"""',
    ].join('\n');

    const parsed = parseCsvRecords(csv);
    expect(parsed.headers).toEqual(['personId', 'timeTypeCode', 'startTime', 'note']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.note).toBe('first, second');
    expect(parsed.rows[1]?.note).toBe('said "hello"');
  });

  it('parses BOM-prefixed files and quoted newlines', () => {
    const csv = [
      '\ufeffexternalId,firstName,lastName,email,note',
      'e1,Ina,Import,ina.import@cueq.local,"line1',
      'line2"',
    ].join('\n');

    const parsed = parseCsvRecords(csv);
    expect(parsed.headers[0]).toBe('externalId');
    expect(parsed.rows[0]?.note).toBe('line1\nline2');
  });

  it('throws for unmatched quotes', () => {
    const csv = [
      'personId,timeTypeCode,startTime,note',
      'p1,WORK,2026-03-11T08:00:00.000Z,"oops',
    ].join('\n');

    expect(() => parseCsvRecords(csv)).toThrow(/unmatched quote/iu);
  });

  it('throws for duplicate header names', () => {
    const csv = ['personId,personId,startTime', 'p1,p2,2026-03-11T08:00:00.000Z'].join('\n');

    expect(() => parseCsvRecords(csv)).toThrow(/duplicate header names/iu);
  });

  it('throws for empty header names', () => {
    const csv = ['personId,,startTime', 'p1,WORK,2026-03-11T08:00:00.000Z'].join('\n');

    expect(() => parseCsvRecords(csv)).toThrow(/header names must be non-empty/iu);
  });

  it('rejects rectangular output amplification before materializing records', () => {
    const headers = Array.from({ length: 100 }, (_, index) => `column${index}`).join(',');
    const rows = Array.from({ length: 2_501 }, () => 'value').join('\n');

    expect(() => parseCsvRecords(`${headers}\n${rows}`)).toThrow(/output cells/iu);
  });

  it('rejects excessive column count while scanning', () => {
    const headers = Array.from({ length: 101 }, (_, index) => `column${index}`).join(',');
    expect(() => parseCsvRecords(`${headers}\nvalue`)).toThrow(/columns/iu);
  });

  it('rejects a quote inside a plain field instead of swallowing the following rows', () => {
    const csv = ['personId,note', 'p1,5" pipe', 'p1,ok', 'p1,6" pipe'].join('\n');

    expect(() => parseCsvRecords(csv)).toThrow(/unexpected quote in line 2/iu);
    expect(() => parseCsvRecords('personId,note\np1,"5" pipe')).toThrow(
      /after a closing quote in line 2/iu,
    );
  });

  it('accepts blanks around a quoted field and a quoted header behind a byte order mark', () => {
    expect(parseCsvRecords('\ufeff"personId",note\r\np1, "a, b" \r\n')).toEqual({
      headers: ['personId', 'note'],
      rows: [{ personId: 'p1', note: 'a, b' }],
      lines: [2],
    });
  });

  it.each(['p1', 'p1,WORK,surplus'])('rejects the row "%s" with a wrong cell count', (row) => {
    expect(() => parseCsvRecords(`personId,timeTypeCode\np0,WORK\n${row}`)).toThrow(
      /line 3 has \d cells, expected 2/iu,
    );
  });

  it('rejects a file without data rows and accepts blank input', () => {
    expect(() => parseCsvRecords('p1,WORK,2026-03-11T08:00:00.000Z')).toThrow(/no data rows/iu);
    expect(parseCsvRecords(' \n')).toEqual({ headers: [], rows: [], lines: [] });
  });

  it('names the wrong separator of a semicolon-separated file', () => {
    expect(() => parseCsvRecords('personId;timeTypeCode\np1;WORK')).toThrow(/semicolon/iu);
  });

  it('counts lines inside quoted fields and skipped blank lines', () => {
    expect(parseCsvRecords('id,note\n1,"a\r\nb"\n\n2,c').lines).toEqual([2, 5]);
  });
});
