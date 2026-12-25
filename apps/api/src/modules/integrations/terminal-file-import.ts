import { parseRequest } from '../../platform/http/validation/zod-validation.pipe.js';
import {
  importTerminalBatch,
  type TerminalBatchImporter,
  type TerminalBatchImportDependencies,
} from './terminal-batch-import.helper.js';
import {
  TerminalSyncBatchFileSchema,
  type TerminalSyncBatchFileInput,
} from './terminal-contracts.js';
import { parseHoneywellCsv } from './terminal-csv-parser.js';

/** Parses the file adapter before forwarding its canonical records to the existing batch transaction. */
export async function importTerminalBatchFile(
  dependencies: TerminalBatchImportDependencies,
  importer: TerminalBatchImporter,
  payload: unknown,
) {
  const parsed = parseRequest(TerminalSyncBatchFileSchema, payload) as TerminalSyncBatchFileInput;
  const { records, ...fileMetrics } = parseHoneywellCsv(parsed.csv);
  const imported = await importTerminalBatch(
    dependencies,
    importer,
    { terminalId: parsed.terminalId, sourceFile: parsed.sourceFile, records },
    fileMetrics,
  );
  return { ...imported, protocol: parsed.protocol, ...fileMetrics };
}
