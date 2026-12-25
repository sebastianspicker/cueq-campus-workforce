/** Provider-neutral trust boundary for adapters that verify external access tokens. */
import type { VerifiedIdentity } from './auth.types.js';

/** Requires adapters to return only identities backed by successful credential verification. */
export interface IdentityProviderPort {
  /** Throws at startup when a setting is missing, so that not every sign-in fails later. */
  assertConfigured(): void;
  verifyAccessToken(token: string): Promise<VerifiedIdentity>;
}
