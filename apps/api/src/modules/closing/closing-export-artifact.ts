/** Builds deterministic payroll export artifacts from ordered time-account rows. */
import { createHash } from 'node:crypto';
import { escapeXml } from './closing-xml.js';

/**
 * A version's bytes never change: stored files stay as they are and are compared with new ones.
 * V2 adds appointment and interval, V3 the personnel number and approved overtime.
 */
type ExportColumn = [name: string, value: string];

export type ClosingExportArtifact = {
  artifact: string;
  checksum: string;
  contentType: string;
  rows: ExportColumn[][];
};

export type ExistingClosingExportRun = {
  id: string;
  format: string;
  checksum: string;
  artifact: string | null;
  contentType: string | null;
  recordCount: number;
};

type Hours = { toString(): string } | number;

type TimeAccountExportSource = {
  personId: string;
  /** Personnel number payroll knows the person by; empty when HR has not entered one. */
  externalId?: string | null;
  assignmentId?: string;
  periodStart?: Date;
  periodEnd?: Date;
  targetHours: Hours;
  actualHours: Hours;
  balance: Hours;
  overtimeHours?: Hours;
};

const hours = (value: Hours) => Number(value).toFixed(2);

function exportRow(account: TimeAccountExportSource, version: number): ExportColumn[] {
  const sums: ExportColumn[] = [
    ['targetHours', hours(account.targetHours)],
    ['actualHours', hours(account.actualHours)],
    ['balance', hours(account.balance)],
  ];
  if (version === 1) return [['personId', account.personId], ...sums];
  const { assignmentId, periodStart, periodEnd } = account;
  if (!assignmentId || !periodStart || !periodEnd) {
    throw new Error('Exports from version 2 require appointment and account interval identifiers.');
  }
  const appointment: ExportColumn[] = [
    ['formatVersion', String(version)],
    ['assignmentId', assignmentId],
    ['periodStart', periodStart.toISOString()],
    ['periodEnd', periodEnd.toISOString()],
  ];
  if (version === 2) return [...appointment, ['personId', account.personId], ...sums];
  return [
    ...appointment,
    ['personId', account.personId],
    ['externalId', account.externalId ?? ''],
    ...sums,
    ['overtimeHours', hours(account.overtimeHours ?? 0)],
  ];
}

/** The personnel number is free text from HR; a spreadsheet must neither split nor run it. */
function csvCell([name, value]: ExportColumn): string {
  if (name !== 'externalId') return value;
  const text = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvArtifact(rows: ExportColumn[][], version: number): string {
  // The header is fixed per version, so that a month without rows has it too.
  const sample = exportRow(
    {
      personId: '',
      assignmentId: '-',
      periodStart: new Date(0),
      periodEnd: new Date(0),
      targetHours: 0,
      actualHours: 0,
      balance: 0,
    },
    version,
  );
  const header = sample.map(([name]) => name).join(',');
  return `${header}\n${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`;
}

function xmlAttribute(name: string, value: string): string {
  return [' ', name, '="', escapeXml(value), '"'].join('');
}

function xmlRow(row: ExportColumn[]): string {
  // XML has always named the person first.
  const person = row.filter(([name]) => name === 'personId');
  const rest = row.filter(([name]) => name !== 'personId');
  return `  <row${[...person, ...rest].map(([name, value]) => xmlAttribute(name, value)).join('')} />`;
}

function xmlArtifact(rows: ExportColumn[][], format: string, closingPeriodId: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<payrollExport${xmlAttribute('format', format)}${xmlAttribute('closingPeriodId', closingPeriodId)}>`,
    ...rows.map(xmlRow),
    '</payrollExport>',
    '',
  ].join('\n');
}

export function buildClosingExportArtifact(
  accounts: TimeAccountExportSource[],
  format: string,
  closingPeriodId: string,
): ClosingExportArtifact {
  const version = Number(format.slice(format.lastIndexOf('_V') + 2));
  const csv = format.startsWith('CSV_');
  const rows = accounts.map((account) => exportRow(account, version));
  const artifact = csv ? csvArtifact(rows, version) : xmlArtifact(rows, format, closingPeriodId);

  return {
    artifact,
    checksum: createHash('sha256').update(artifact).digest('hex'),
    contentType: csv ? 'text/csv' : 'application/xml',
    rows,
  };
}

/** Which run it was; the file itself is fetched through the audited download. */
export function closingExportResponse(run: ExistingClosingExportRun) {
  return {
    runId: run.id,
    format: run.format,
    checksum: run.checksum,
    recordCount: run.recordCount,
  };
}
