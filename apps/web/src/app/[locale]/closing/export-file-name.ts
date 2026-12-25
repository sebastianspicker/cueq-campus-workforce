import type { ClosingPeriod } from '@cueq/contracts';

/** "lohn-2026-02-bibliothek-2.csv": sorts by month and tells revisions apart. */
export function exportFileName(
  period: Pick<ClosingPeriod, 'periodStart' | 'organizationUnitName'>,
  run: Pick<ClosingPeriod['exportRuns'][number], 'format' | 'revision'>,
): string {
  const unit = (period.organizationUnitName ?? 'gesamt')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/gu, '');
  const extension = run.format.startsWith('XML') ? 'xml' : 'csv';
  return `lohn-${period.periodStart.slice(0, 7)}-${unit}-${run.revision}.${extension}`;
}
