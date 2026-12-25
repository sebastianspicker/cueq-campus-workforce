/** Provides transaction-scoped PostgreSQL advisory locks for concurrent mutations. */
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@cueq/database';

/** PostgreSQL advisory-lock primitives. Callers must acquire shared scopes in their documented order. */
type TransactionLockClient = Pick<Prisma.TransactionClient, '$queryRaw'>;

const PERSON_WRITE_BUSY = {
  code: 'PERSON_WRITE_IN_PROGRESS',
  message: 'Another time or absence write for this person is in progress.',
};

/** PostgreSQL gave up waiting because of `lock_timeout`, or ended a deadlock. */
const gaveUpWaiting = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  (error.meta?.code === '55P03' || error.meta?.code === '40P01');

async function acquireTransactionLock(
  tx: TransactionLockClient,
  key: string,
  conflict: { code: string; message: string },
): Promise<void> {
  const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
    SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired
  `;

  if (!lock?.acquired) {
    throw new ConflictException({
      ...conflict,
      retryable: true,
    });
  }
}

/**
 * Serializes mutations affecting one or more people. IDs are sorted to prevent lock-order deadlocks.
 */
export async function lockPersonWrites(
  tx: TransactionLockClient,
  personIds: Iterable<string>,
): Promise<void> {
  const keys = [...new Set(personIds)]
    .sort((left, right) => left.localeCompare(right))
    .map((personId) => `cueq:person-write:${personId}`);
  if (keys.length === 0) return;

  // One statement for everyone: a terminal batch can name thousands of people.
  const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
    SELECT bool_and(pg_try_advisory_xact_lock(hashtextextended(key, 0))) AS acquired
    FROM unnest(${keys}::text[]) AS key
  `;
  if (!lock?.acquired) {
    throw new ConflictException({ ...PERSON_WRITE_BUSY, retryable: true });
  }
}

/**
 * For bulk work: waits a few seconds for each person instead of failing at the first busy one.
 * Only one bulk writer may use it at a time, or two of them could wait for each other.
 */
export async function lockPersonWritesWaiting(
  tx: TransactionLockClient & Pick<Prisma.TransactionClient, '$executeRaw'>,
  personIds: Iterable<string>,
): Promise<void> {
  const keys = [...new Set(personIds)]
    .sort((left, right) => left.localeCompare(right))
    .map((personId) => `cueq:person-write:${personId}`);
  if (keys.length === 0) return;

  await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
  try {
    await tx.$queryRaw`
      SELECT count(pg_advisory_xact_lock(hashtextextended(key, 0))::text) AS locked
      FROM unnest(${keys}::text[]) AS key
    `;
  } catch (error) {
    if (!gaveUpWaiting(error)) throw error;
    throw new ConflictException({ ...PERSON_WRITE_BUSY, retryable: true });
  }
  await tx.$executeRaw`SET LOCAL lock_timeout TO DEFAULT`;
}

/** Acquires the closing-period mutation barrier for the lifetime of the current transaction. */
export async function lockClosingPeriodWrites(
  tx: TransactionLockClient,
  closingPeriodId: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:closing-period-write:${closingPeriodId}`, {
    code: 'CLOSING_PERIOD_WRITE_IN_PROGRESS',
    message: 'Another write for this closing period is in progress.',
  });
}

/**
 * Shared side of the closing-period barrier for ordinary writers: writers run concurrently,
 * but fail fast while a closing transition holds {@link lockClosingPeriodWrites}.
 */
export async function lockClosingPeriodWritesShared(
  tx: TransactionLockClient,
  closingPeriodId: string,
): Promise<void> {
  const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
    SELECT pg_try_advisory_xact_lock_shared(hashtextextended(${`cueq:closing-period-write:${closingPeriodId}`}, 0)) AS acquired
  `;
  if (!lock?.acquired) {
    throw new ConflictException({
      code: 'CLOSING_PERIOD_WRITE_IN_PROGRESS',
      message: 'Another write for this closing period is in progress.',
      retryable: true,
    });
  }
}

/**
 * Serializes one terminal/checksum pair so retrying the same batch cannot create a parallel ingestion run.
 */
export async function lockTerminalIngestion(
  tx: TransactionLockClient,
  terminalId: string,
  ingestionChecksum: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:terminal-ingestion:${terminalId}:${ingestionChecksum}`, {
    code: 'TERMINAL_INGESTION_IN_PROGRESS',
    message: 'This terminal batch is already being imported.',
  });
}

/**
 * Serializes mutations across one or more rosters. IDs are sorted to prevent lock-order deadlocks.
 */
export async function lockRosterWrites(
  tx: TransactionLockClient,
  rosterIds: Iterable<string>,
): Promise<void> {
  const sortedRosterIds = [...new Set(rosterIds)].sort((left, right) => left.localeCompare(right));

  for (const rosterId of sortedRosterIds) {
    await acquireTransactionLock(tx, `cueq:roster-write:${rosterId}`, {
      code: 'ROSTER_WRITE_IN_PROGRESS',
      message: 'Another write for this roster is in progress.',
    });
  }
}

/** Prevents concurrent roster creation for the same organization unit. */
export async function lockOrganizationRosterWrites(
  tx: TransactionLockClient,
  organizationUnitId: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:organization-roster-write:${organizationUnitId}`, {
    code: 'ORGANIZATION_ROSTER_WRITE_IN_PROGRESS',
    message: 'Another roster for this organization unit is being created.',
  });
}

/** Serializes activation or replacement of a logical policy version. */
export async function lockPolicyWrites(
  tx: TransactionLockClient,
  policyKey: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:policy-write:${policyKey}`, {
    code: 'POLICY_WRITE_IN_PROGRESS',
    message: 'Another version of this policy is being written.',
  });
}

/**
 * Blocking shared lock on a policy scope: many readers run concurrently, writers wait for them.
 * Lock order: policy/routing scope first, then person locks. Never take it after a person lock.
 */
export async function lockPolicyReadsShared(
  tx: TransactionLockClient,
  policyKey: string,
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`cueq:policy-write:${policyKey}`}, 0))::text AS locked`; // void result is not deserializable
}

/** Blocking exclusive lock on the same key as {@link lockPolicyReadsShared}; waits instead of failing. */
export async function lockPolicyWritesExclusive(
  tx: TransactionLockClient,
  policyKey: string,
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cueq:policy-write:${policyKey}`}, 0))::text AS locked`; // void result is not deserializable
}

/** Serializes external record identities before acquiring individual person locks. */
export async function lockHrSourceWrites(
  tx: TransactionLockClient,
  sourceSystemId: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:hr-source-write:${sourceSystemId}`, {
    code: 'HR_RECONCILIATION_IN_PROGRESS',
    message: 'This source is already being reconciled.',
  });
}

/** Serializes project archival, membership and allocations after person locks. */
export async function lockProjectWrites(
  tx: TransactionLockClient,
  projectId: string,
): Promise<void> {
  await acquireTransactionLock(tx, `cueq:project-write:${projectId}`, {
    code: 'PROJECT_WRITE_IN_PROGRESS',
    message: 'This project is already being updated.',
  });
}

/**
 * Shared side of the project barrier, for time allocations: they run side by side and wait for a
 * change of the project, which holds {@link lockProjectWrites}.
 */
export async function lockProjectWritesShared(
  tx: TransactionLockClient,
  projectId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`cueq:project-write:${projectId}`}, 0))::text AS locked`; // void result is not deserializable
}

/** Fences appointment membership while a closing population is checked and exported. */
export async function lockEmploymentPopulationWrites(tx: TransactionLockClient): Promise<void> {
  await acquireTransactionLock(tx, 'cueq:employment-population', {
    code: 'EMPLOYMENT_POPULATION_WRITE_IN_PROGRESS',
    message: 'Employment population is being changed or checked for closing.',
  });
}
