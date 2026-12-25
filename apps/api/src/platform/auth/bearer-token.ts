/** Reads the bearer token from the request headers and refuses malformed or oversized values. */
import { UnauthorizedException } from '@nestjs/common';

const MAX_BEARER_TOKEN_LENGTH = 8192;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

export function bearerToken(headers: Record<string, string | string[] | undefined>): string {
  const authorizationHeader = headers.authorization;
  if (Array.isArray(authorizationHeader) && authorizationHeader.length !== 1) {
    throw new UnauthorizedException('Multiple Authorization headers are not allowed.');
  }

  const authorization = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]?.trim()
    : authorizationHeader?.trim();
  const token = authorization ? /^Bearer\s+(.+)$/iu.exec(authorization)?.[1]?.trim() : undefined;
  if (!token) {
    throw new UnauthorizedException('Missing Bearer token.');
  }
  if (token.length > MAX_BEARER_TOKEN_LENGTH) {
    throw new UnauthorizedException('Bearer token is too large.');
  }
  if (CONTROL_CHAR_PATTERN.test(token)) {
    throw new UnauthorizedException('Bearer token is malformed.');
  }

  return token;
}
