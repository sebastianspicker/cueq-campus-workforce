/** Validates and normalizes Honeywell CSV rows without service or database dependencies. */
import { BadRequestException } from '@nestjs/common';
import { parseCsvRecords } from '../../platform/serialization/csv/parse-csv.js';
import { TerminalRecordSchema, type TerminalRecord } from './terminal-contracts.js';

const MAX_REPORTED_MALFORMED_ROWS = 100;

type MalformedRow = { line: number; field: string; message: string };

export type HoneywellCsvParseResult = {
  records: TerminalRecord[];
  rawRows: number;
  validRows: number;
  malformedRows: number;
  /** The first malformed rows, without cell contents. */
  malformedRowDetails: MalformedRow[];
};

function parseHoneywellRows(rows: Array<Record<string, string>>, lines: number[]) {
  const records: TerminalRecord[] = [];
  const malformed: MalformedRow[] = [];

  rows.forEach((raw, index) => {
    const parsed = TerminalRecordSchema.safeParse({
      personId: raw.personId || undefined,
      personExternalId: raw.personExternalId || undefined,
      assignmentId: raw.assignmentId || undefined,
      timeTypeCode: raw.timeTypeCode,
      startTime: raw.startTime,
      endTime: raw.endTime || undefined,
      note: raw.note || undefined,
    });
    if (parsed.success) {
      records.push(parsed.data);
      return;
    }
    const [issue] = parsed.error.issues;
    malformed.push({
      line: lines[index] ?? 0,
      field: String(issue?.path[0] ?? ''),
      message: issue?.message ?? 'Invalid value',
    });
  });

  return { records, malformed };
}

/** Parses known Honeywell headers and reports malformed data rows instead of importing them. */
export function parseHoneywellCsv(csv: string): HoneywellCsvParseResult {
  let parsedCsv: ReturnType<typeof parseCsvRecords>;
  try {
    parsedCsv = parseCsvRecords(csv);
  } catch (error) {
    throw new BadRequestException(
      `Invalid Honeywell CSV payload: ${error instanceof Error ? error.message : 'parse error'}`,
    );
  }
  const { headers, rows, lines } = parsedCsv;
  if (headers.length === 0) {
    return { records: [], rawRows: 0, validRows: 0, malformedRows: 0, malformedRowDetails: [] };
  }

  const missingHeader = ['timeTypeCode', 'startTime'].find(
    (required) => !headers.includes(required),
  );
  if (missingHeader) {
    throw new BadRequestException(`Missing required Honeywell CSV column: ${missingHeader}`);
  }
  if (!headers.includes('personId') && !headers.includes('personExternalId')) {
    throw new BadRequestException(
      'Missing required Honeywell CSV column: personId or personExternalId',
    );
  }

  const { records, malformed } = parseHoneywellRows(rows, lines);
  const malformedRowDetails = malformed.slice(0, MAX_REPORTED_MALFORMED_ROWS);
  if (rows.length > 0 && records.length === 0) {
    const [first] = malformedRowDetails;
    throw new BadRequestException(
      `Honeywell CSV contains no valid data rows. Line ${first?.line}, ${first?.field}: ${first?.message}.`,
    );
  }
  return {
    records,
    rawRows: rows.length,
    validRows: records.length,
    malformedRows: malformed.length,
    malformedRowDetails,
  };
}
