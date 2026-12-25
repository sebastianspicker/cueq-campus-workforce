/** Shared-token verifier with timing-safe equal-length comparison and no production fallback credential. */
import { timingSafeEqual } from 'node:crypto';
import { ForbiddenException, InternalServerErrorException, Logger } from '@nestjs/common';
import { isDevelopmentOrTest } from '../../../platform/runtime-environment.js';

/** Missing tokens only disable their own routes, so the API still starts. */
export function warnAboutMissingIntegrationTokens() {
  if (isDevelopmentOrTest()) return;
  for (const name of ['HR_IMPORT_TOKEN', 'TERMINAL_GATEWAY_TOKEN']) {
    if (process.env[name]?.trim()) continue;
    new Logger('Integrations').warn(`${name} is not set; every request that needs it will fail.`);
  }
}

function tokenMatches(input: string, expected: string): boolean {
  const left = Buffer.from(input, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    return false;
  }

  return timingSafeEqual(left, right);
}

/** Enforces the configured integration token and reports missing production configuration separately. */
export function assertIntegrationToken(
  token: string | string[] | undefined,
  envVar: string,
  fallback: string,
) {
  const configured = process.env[envVar]?.trim();
  const expected = configured || (isDevelopmentOrTest() ? fallback : '');
  const normalized = Array.isArray(token) ? (token.length === 1 ? token[0] : undefined) : token;
  const received = normalized?.trim();

  if (!expected) {
    throw new InternalServerErrorException(`Missing integration token configuration: ${envVar}.`);
  }

  if (!received || !tokenMatches(received, expected)) {
    throw new ForbiddenException('Invalid integration token.');
  }
}
