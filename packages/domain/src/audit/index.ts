/** Builds deeply immutable audit entries so downstream code cannot rewrite recorded facts. */
import { randomUUID } from 'node:crypto';
import { toIso } from '../calendar/instant.js';
import type { CoreAuditEntryDraftContract } from '../generated/schema-contracts.js';
import type { AuditEntryDraft, DeepReadonly } from '../types.js';
import { deepFreeze } from './immutability.js';

export type BuildAuditEntryInput = CoreAuditEntryDraftContract['input'] & {
  id?: string;
  timestamp?: string;
  metadata?: Record<string, unknown>;
};

/**
 * A deep copy in the form the JSON column stores, so that freezing never reaches the caller's
 * objects. `structuredClone` would turn a decimal into its internal digits.
 */
function jsonCopy<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Create an identified, timestamped, deeply frozen audit draft without mutating caller payloads. */
export function buildAuditEntry(input: BuildAuditEntryInput): DeepReadonly<AuditEntryDraft> {
  const entry: AuditEntryDraft = {
    id: input.id ?? randomUUID(),
    timestamp: input.timestamp ?? toIso(),
    actorId: input.actorId,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: jsonCopy(input.before),
    after: jsonCopy(input.after),
    reason: input.reason ?? null,
    metadata: jsonCopy(input.metadata),
  };

  return deepFreeze(entry) as DeepReadonly<AuditEntryDraft>;
}
