/** Small dependency-free CSV parser for import payloads, including quoted fields and BOM cleanup. */
import { consumeRowBreak, type CsvParserState, type CsvRow } from './csv-parser-state.js';
import { consumeDelimiter, consumeLineBreak } from './csv-token-consumers.js';

const MAX_CSV_COLUMNS = 100;
const MAX_CSV_DATA_ROWS = 10_000;
const MAX_CSV_OUTPUT_CELLS = 250_000;

function consumeQuote(state: CsvParserState, next: string | undefined): number {
  if (state.field === 'quoted') {
    if (next === '"') {
      state.current += '"';
      return 1;
    }
    state.field = 'closed';
    return 0;
  }
  // A quote inside a plain field would swallow every row up to the next quote.
  if (state.field === 'closed' || state.current.trim()) {
    throw new Error(
      `CSV parse error: unexpected quote in line ${state.line}. Put the whole field in quotes and double the quotes inside it.`,
    );
  }
  state.current = '';
  state.field = 'quoted';
  return 0;
}

function consumeCharacter(state: CsvParserState, char: string, next: string | undefined): number {
  if (char === '"') return consumeQuote(state, next);
  if (consumeDelimiter(state, char)) return 0;
  const lineBreakOffset = consumeLineBreak(state, char, next);
  if (lineBreakOffset !== null) return lineBreakOffset;
  if (state.field === 'closed') {
    if (char.trim()) {
      throw new Error(
        `CSV parse error: unexpected text after a closing quote in line ${state.line}.`,
      );
    }
    return 0;
  }
  state.current += char;
  return 0;
}

function parseCsvRows(csv: string): CsvRow[] {
  const state: CsvParserState = {
    rows: [],
    row: [],
    current: '',
    field: 'plain',
    line: 1,
    rowLine: 1,
  };

  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index];
    if (char) index += consumeCharacter(state, char, csv[index + 1]);
    if (state.row.length >= MAX_CSV_COLUMNS) {
      throw new Error(`CSV parse error: at most ${MAX_CSV_COLUMNS} columns are allowed.`);
    }
    if (state.rows.length > MAX_CSV_DATA_ROWS + 1) {
      throw new Error(`CSV parse error: at most ${MAX_CSV_DATA_ROWS} data rows are allowed.`);
    }
  }

  if (state.field === 'quoted') {
    throw new Error(
      `CSV parse error: unmatched quote in the record that starts in line ${state.rowLine}.`,
    );
  }

  if (state.current.length > 0 || state.row.length > 0) {
    consumeRowBreak(state);
  }

  return state.rows;
}

/**
 * Parses header-based CSV input and rejects ambiguous input before import processing.
 * Blank input has no headers. `lines` holds the line of the file each row starts on.
 */
export function parseCsvRecords(csv: string): {
  headers: string[];
  rows: Array<Record<string, string>>;
  lines: number[];
} {
  // The byte order mark goes first: a quoted header behind it must still start its field.
  const [headerRow, ...dataRows] = parseCsvRows(csv.replace(/^\ufeff/u, ''));
  if (!headerRow) {
    return { headers: [], rows: [], lines: [] };
  }

  const headers = headerRow.cells;
  if (headers.length === 1 && headers[0]?.includes(';')) {
    throw new Error(
      'CSV parse error: semicolon-separated files are not supported; export with commas.',
    );
  }
  if (dataRows.length === 0) {
    throw new Error('CSV parse error: there are no data rows below the header line.');
  }
  if (headers.length > MAX_CSV_COLUMNS) {
    throw new Error(`CSV parse error: at most ${MAX_CSV_COLUMNS} columns are allowed.`);
  }
  if (dataRows.length > MAX_CSV_DATA_ROWS) {
    throw new Error(`CSV parse error: at most ${MAX_CSV_DATA_ROWS} data rows are allowed.`);
  }
  if (headers.length * dataRows.length > MAX_CSV_OUTPUT_CELLS) {
    throw new Error(`CSV parse error: at most ${MAX_CSV_OUTPUT_CELLS} output cells are allowed.`);
  }
  if (headers.some((header) => header.length === 0)) {
    throw new Error('CSV parse error: header names must be non-empty.');
  }
  if (new Set(headers).size !== headers.length) {
    throw new Error('CSV parse error: duplicate header names are not allowed.');
  }

  const rows = dataRows.map(({ cells, line }) => {
    if (cells.length !== headers.length) {
      throw new Error(
        `CSV parse error: the row in line ${line} has ${cells.length} cells, expected ${headers.length}.`,
      );
    }
    return Object.fromEntries(headers.map((header, idx) => [header, cells[idx] ?? '']));
  });

  return { headers, rows, lines: dataRows.map(({ line }) => line) };
}
