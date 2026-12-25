/** Pages through the findings of a checklist item, which are computed and not stored. */
import type { ChecklistFinding } from '@cueq/domain';
import { cursorPage, parseCursor } from '../../persistence/queries/cursor-page.js';

const FIELD = 'checklistFinding';

/** One page in date order; findings without a date count as the start of the period. */
export function checklistFindingPage(
  findings: ChecklistFinding[],
  periodStart: Date,
  query: { cursor?: string; limit: number },
) {
  const seen = new Map<string, number>();
  const rows = findings.map((finding) => {
    const at = new Date(finding.from ?? finding.day ?? periodStart);
    const key = [
      finding.personId,
      finding.assignmentId,
      finding.bookingId,
      finding.workflowId,
      finding.reason,
    ].join(':');
    const stamped = `${at.toISOString()}${key}`;
    const repeat = seen.get(stamped) ?? 0;
    seen.set(stamped, repeat + 1);
    return { id: `${key}:${String(repeat).padStart(4, '0')}`, at, finding };
  });
  rows.sort(
    (left, right) =>
      left.at.getTime() - right.at.getTime() ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  const cursor = query.cursor ? parseCursor(FIELD, query.cursor) : null;
  const after = cursor ? Date.parse(cursor.at) : 0;
  const rest = cursor
    ? rows.filter(
        (row) => row.at.getTime() > after || (row.at.getTime() === after && row.id > cursor.id),
      )
    : rows;
  return cursorPage(
    rest,
    query.limit,
    FIELD,
    (row) => row.at,
    (row) => row.finding,
  );
}
