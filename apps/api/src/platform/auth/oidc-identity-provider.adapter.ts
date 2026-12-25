/** OIDC trust adapter that verifies issuer tokens and maps only supported identity claims. */
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { identityFromClaims } from './identity-claims.js';
import type { IdentityProviderPort } from './identity-provider.port.js';
import type { VerifiedIdentity } from './auth.types.js';
import { assertSettings, identityProviderUrl } from './required-settings.js';

const METADATA_TIMEOUT_MS = 5_000;

/** Unreachable or broken signing keys say nothing about the token, unlike all other jose errors. */
function isTokenError(error: unknown): boolean {
  return (
    error instanceof errors.JOSEError &&
    !(error instanceof errors.JWKSTimeout) &&
    !(error instanceof errors.JWKSInvalid) &&
    error.code !== errors.JOSEError.code
  );
}

/** Converts verified OIDC access tokens into the application identity contract. */
@Injectable()
export class OidcIdentityProviderAdapter implements IdentityProviderPort {
  private readonly logger = new Logger(OidcIdentityProviderAdapter.name);
  private readonly issuer = process.env.OIDC_ISSUER_URL;
  private readonly audience = process.env.OIDC_CLIENT_ID;
  private readonly jwksUri = process.env.OIDC_JWKS_URI;
  private keys: Promise<JWTVerifyGetKey> | undefined;

  assertConfigured(): void {
    assertSettings('OIDC', { OIDC_ISSUER_URL: this.issuer, OIDC_CLIENT_ID: this.audience });
    identityProviderUrl('OIDC_ISSUER_URL', this.issuer ?? '');
    if (this.jwksUri) identityProviderUrl('OIDC_JWKS_URI', this.jwksUri);
  }

  async verifyAccessToken(token: string): Promise<VerifiedIdentity> {
    if (!this.issuer || !this.audience) {
      throw new UnauthorizedException('OIDC is not configured.');
    }

    let claims: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, await this.signingKeys(this.issuer), {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['RS256', 'PS256', 'ES256'],
        // jose checks `exp` only if it is present; without it a copied token would work forever.
        requiredClaims: ['exp'],
      });
      claims = verified.payload;
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
      if (isTokenError(error)) {
        this.logger.warn(`OIDC token validation failed: ${reason}`);
        throw new UnauthorizedException('OIDC token validation failed.');
      }
      this.logger.error(`OIDC signing keys could not be loaded: ${reason}`);
      throw new ServiceUnavailableException({
        code: 'IDENTITY_PROVIDER_UNAVAILABLE',
        message: 'The sign-in service does not answer. Wait a moment and try again.',
        retryable: true,
      });
    }
    return identityFromClaims(claims);
  }

  /** The key address is read once; a failed attempt is not kept, so the next request retries. */
  private signingKeys(issuer: string): Promise<JWTVerifyGetKey> {
    this.keys ??= this.keyAddress(issuer).then(
      (url) => createRemoteJWKSet(url),
      (error: unknown) => {
        this.keys = undefined;
        throw error;
      },
    );
    return this.keys;
  }

  private async keyAddress(issuer: string): Promise<URL> {
    if (this.jwksUri) return identityProviderUrl('OIDC_JWKS_URI', this.jwksUri);

    const response = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error('The issuer metadata could not be read.');
    const metadata = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown } | null;
    // Metadata of another issuer would make cueq trust that issuer's keys.
    if (metadata?.issuer !== issuer || typeof metadata.jwks_uri !== 'string') {
      throw new Error('The issuer metadata does not belong to OIDC_ISSUER_URL.');
    }
    return identityProviderUrl('jwks_uri', metadata.jwks_uri);
  }
}
