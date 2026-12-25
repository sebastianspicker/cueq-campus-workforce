/** Reads the chosen file the way the server will, far enough to show what would be imported. */
const REQUIRED = ['personId', 'externalRecordId', 'expectedSourceRevision', 'revision'];

export type CsvProblem = 'encoding' | 'size' | 'format';
export interface CsvPreview {
  csv: string;
  headers: string[];
  rows: string[][];
}

function cells(text: string): string[][] | null {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') cell += text[++index];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',' || char === '\n') {
      rows.at(-1)?.push(cell);
      cell = '';
      if (char === '\n') rows.push([]);
    } else if (char !== '\r') cell += char;
  }
  rows.at(-1)?.push(cell);
  return quoted ? null : rows.filter((row) => row.some((value) => value.trim()));
}

/** Excel's "CSV (Windows)" is not UTF-8 and would put replacement characters into records. */
export function readCsv(bytes: ArrayBuffer): CsvPreview | CsvProblem {
  if (bytes.byteLength > 65_536) return 'size';
  let csv: string;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'encoding';
  }
  const [headers, ...rows] = cells(csv) ?? [];
  const usable =
    headers &&
    REQUIRED.every((key) => headers.includes(key)) &&
    rows.length > 0 &&
    rows.length <= 500 &&
    rows.every((row) => row.length === headers.length);
  return usable ? { csv, headers, rows } : 'format';
}
