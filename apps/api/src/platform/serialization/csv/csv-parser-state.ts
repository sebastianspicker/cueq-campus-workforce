/** Mutable scanner state shared only within the CSV parser implementation. */
export interface CsvParserState {
  rows: CsvRow[];
  row: string[];
  current: string;
  /** Quotes only have a meaning around a whole field; `closed` is the rest of a quoted field. */
  field: 'plain' | 'quoted' | 'closed';
  line: number;
  rowLine: number;
}

/** The cells of one record and the line of the file it starts on. */
export interface CsvRow {
  cells: string[];
  line: number;
}

/** Finalizes a non-empty row and resets field accumulation for the next record. */
export function consumeRowBreak(state: CsvParserState) {
  const cells = [...state.row, state.current].map((cell) => cell.trim());
  if (cells.some((cell) => cell.length > 0)) {
    state.rows.push({ cells, line: state.rowLine });
  }
  state.row = [];
  state.current = '';
  state.field = 'plain';
}
