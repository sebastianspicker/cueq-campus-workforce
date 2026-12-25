import { describe, expect, it } from 'vitest';
import { buildClosingExportArtifact } from './closing-export-artifact.js';

const account = {
  personId: 'person-1',
  assignmentId: 'assignment-1',
  periodStart: new Date('2026-03-01T00:00:00.000Z'),
  periodEnd: new Date('2026-03-31T23:59:59.000Z'),
  targetHours: 160,
  actualHours: 162.5,
  balance: 2.5,
};

describe('closing export versions', () => {
  it('keeps the historical CSV V1 bytes unchanged', () => {
    const result = buildClosingExportArtifact([account], 'CSV_V1', 'period-1');

    expect(result.artifact).toBe(
      'personId,targetHours,actualHours,balance\nperson-1,160.00,162.50,2.50\n',
    );
  });

  it('adds stable appointment and account interval identifiers to CSV V2', () => {
    const result = buildClosingExportArtifact([account], 'CSV_V2', 'period-1');

    expect(result.artifact).toContain(
      'formatVersion,assignmentId,periodStart,periodEnd,personId,targetHours,actualHours,balance',
    );
    expect(result.artifact).toContain(
      '2,assignment-1,2026-03-01T00:00:00.000Z,2026-03-31T23:59:59.000Z,person-1,160.00,162.50,2.50',
    );
  });

  it('keeps the CSV V2 bytes unchanged when payroll fields are known', () => {
    const source = { ...account, externalId: 'P-0815', overtimeHours: 4 };
    expect(buildClosingExportArtifact([source], 'CSV_V2', 'period-1').artifact).toBe(
      'formatVersion,assignmentId,periodStart,periodEnd,personId,targetHours,actualHours,balance\n' +
        '2,assignment-1,2026-03-01T00:00:00.000Z,2026-03-31T23:59:59.000Z,person-1,160.00,162.50,2.50\n',
    );
  });

  it('names people by their personnel number and lists approved overtime in V3', () => {
    const source = { ...account, externalId: 'P-0815', overtimeHours: 4 };
    expect(buildClosingExportArtifact([source], 'CSV_V3', 'period-1').artifact).toBe(
      'formatVersion,assignmentId,periodStart,periodEnd,personId,externalId,targetHours,actualHours,balance,overtimeHours\n' +
        '3,assignment-1,2026-03-01T00:00:00.000Z,2026-03-31T23:59:59.000Z,person-1,P-0815,160.00,162.50,2.50,4.00\n',
    );
    expect(buildClosingExportArtifact([source], 'XML_V3', 'period-1').artifact).toContain(
      'formatVersion="3" assignmentId="assignment-1" periodStart="2026-03-01T00:00:00.000Z" periodEnd="2026-03-31T23:59:59.000Z" externalId="P-0815" targetHours="160.00" actualHours="162.50" balance="2.50" overtimeHours="4.00"',
    );
  });

  it('keeps a personnel number from breaking a CSV row or running as a formula', () => {
    const rows = (externalId: string | null) =>
      buildClosingExportArtifact(
        [{ ...account, externalId, overtimeHours: 0 }],
        'CSV_V3',
        'period-1',
      ).artifact.split('\n')[1];
    expect(rows('=1,2')).toContain('person-1,"\'=1,2",160.00');
    expect(rows(null)).toContain('person-1,,160.00');
  });
});
