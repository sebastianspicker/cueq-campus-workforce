/** Token consumers shared by the stateful CSV parser to keep delimiter and newline rules consistent. */
import { consumeRowBreak, type CsvParserState } from './csv-parser-state.js';

/** Consumes a delimiter only outside quoted fields. */
export function consumeDelimiter(state: CsvParserState, char: string): boolean {
  if (char !== ',' || state.field === 'quoted') return false;
  state.row.push(state.current);
  state.current = '';
  state.field = 'plain';
  return true;
}

/** Counts LF, CR, and CRLF as one line and ends the record when they stand outside quotes. */
export function consumeLineBreak(
  state: CsvParserState,
  char: string,
  next: string | undefined,
): number | null {
  if (char !== '\n' && char !== '\r') return null;
  state.line += 1;
  const isPair = char === '\r' && next === '\n';
  if (state.field === 'quoted') {
    state.current += isPair ? '\r\n' : char;
  } else {
    consumeRowBreak(state);
    state.rowLine = state.line;
  }
  return isPair ? 1 : 0;
}
