/** Refuses a database session outside UTC, which would shift stored and compared times. */
import type { Logger } from '@nestjs/common';
import type { PrismaService } from '../persistence/prisma.service.js';
import { isDevelopmentOrTest } from './runtime-environment.js';

/**
 * Time columns hold UTC without a zone, while their defaults follow the session's time zone.
 */
export async function assertUtcSession(
  db: Pick<PrismaService, '$queryRaw'>,
  logger: Pick<Logger, 'warn'>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const [row] = await db.$queryRaw<Array<{ TimeZone: string }>>`SHOW TimeZone`;
  const zone = row?.TimeZone ?? 'unknown';
  if (/^(etc\/)?(utc|gmt)$/i.test(zone)) return;
  const message = `The database session uses time zone ${zone}, not UTC. Run ALTER ROLE <user> SET timezone TO 'UTC' for the database user, then start the API again.`;
  if (!isDevelopmentOrTest(env)) throw new Error(message);
  logger.warn(message);
}
