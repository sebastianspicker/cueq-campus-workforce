/** Shapes audit entries for readers: who and which fields for all, values only for configuration. */
import type { AuditEntryItem } from '@cueq/contracts';
import type { Prisma } from '@cueq/database';

/** Objects that never hold personal data. Everything else only names the changed fields. */
const VALUES_VISIBLE: ReadonlySet<string> = new Set([
  'ClosingPeriod',
  'EmploymentGroup',
  'HolidayCalendar',
  'TimeThresholdPolicy',
  'WorkflowPolicy',
]);

/** For these the writer stores what was replaced as a list, the entry in force first. */
const REPLACED_AS_LIST: ReadonlySet<string> = new Set(['TimeThresholdPolicy', 'WorkflowPolicy']);

// Earlier versions stored lists as {"0":…}; those rows cannot be rewritten.
function replaced(entityType: string, before: Prisma.JsonValue): Prisma.JsonValue {
  if (!REPLACED_AS_LIST.has(entityType)) return before;
  if (Array.isArray(before)) return before[0] ?? null;
  const first = record(before)?.['0'];
  return first === undefined ? before : (first as Prisma.JsonValue);
}

function record(value: Prisma.JsonValue): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function changedFields(before: Prisma.JsonValue, after: Prisma.JsonValue): string[] {
  const old = record(before) ?? {};
  const next = record(after) ?? {};
  return (
    [...new Set([...Object.keys(old), ...Object.keys(next)])]
      // A new version has a new id, which says nothing to a reader.
      .filter((key) => key !== 'id' && JSON.stringify(old[key]) !== JSON.stringify(next[key]))
      .sort()
  );
}

export function toAuditEntryItem(
  entry: {
    id: string;
    timestamp: Date;
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    reason: string | null;
    automatic: boolean;
    before: Prisma.JsonValue;
    after: Prisma.JsonValue;
  },
  names: ReadonlyMap<string, string>,
): AuditEntryItem {
  const { before: stored, after, ...rest } = entry;
  const before = replaced(entry.entityType, stored);
  return {
    ...rest,
    timestamp: entry.timestamp.toISOString(),
    actorName: names.get(entry.actorId) ?? null,
    changedFields: changedFields(before, after),
    values: VALUES_VISIBLE.has(entry.entityType)
      ? { before: record(before), after: record(after) }
      : null,
  };
}
