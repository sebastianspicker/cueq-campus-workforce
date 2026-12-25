/** Maps verified token claims to the identity that is matched against a person record. */
import { UnauthorizedException } from '@nestjs/common';
import type { VerifiedIdentity } from './auth.types.js';

function textClaim(claims: Record<string, unknown>, name: string): string {
  const value = claims[name];
  // Converting other types would turn `["E1"]` or `{}` into an identifier nobody issued.
  if (typeof value !== 'string' || !value.trim()) {
    throw new UnauthorizedException(`The token needs a "${name}" claim with a text value.`);
  }
  return value;
}

/** AUTH_SUBJECT_CLAIM names the claim that carries the imported externalId. */
export function identityFromClaims(claims: Record<string, unknown>): VerifiedIdentity {
  const subjectClaim = process.env.AUTH_SUBJECT_CLAIM?.trim() || 'sub';
  return {
    subject: textClaim(claims, subjectClaim),
    email: textClaim(claims, 'email'),
    claims,
  };
}
