/** SAML bridge adapter that verifies shared-secret JWTs carrying mapped identity claims. */
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { jwtVerify } from 'jose';
import { identityFromClaims } from './identity-claims.js';
import type { IdentityProviderPort } from './identity-provider.port.js';
import type { VerifiedIdentity } from './auth.types.js';
import { assertSettings } from './required-settings.js';

/** A shorter secret can be guessed offline from a single token. */
const MIN_SECRET_BYTES = 32;
const MAX_TOKEN_AGE_SECONDS = 12 * 60 * 60;
/** Two synchronized clocks still differ a little; the expiry gets no such tolerance. */
const CLOCK_SKEW_SECONDS = 30;

function assertRecentlyIssued(issuedAt: number | undefined): void {
  const age = Date.now() / 1000 - (issuedAt ?? Number.NaN);
  if (!(age >= -CLOCK_SKEW_SECONDS && age <= MAX_TOKEN_AGE_SECONDS)) {
    throw new Error('The token has no usable issue time.');
  }
}

/** Converts verified bridge-JWT claims into the shared identity contract. */
@Injectable()
export class SamlIdentityProviderAdapter implements IdentityProviderPort {
  private readonly issuer = process.env.SAML_ISSUER;
  private readonly audience = process.env.SAML_AUDIENCE;
  private readonly sharedSecret = process.env.SAML_JWT_SECRET;

  assertConfigured(): void {
    assertSettings('SAML', {
      SAML_ISSUER: this.issuer,
      SAML_AUDIENCE: this.audience,
      SAML_JWT_SECRET: this.sharedSecret,
    });
    if (Buffer.byteLength(this.sharedSecret ?? '', 'utf8') < MIN_SECRET_BYTES) {
      throw new Error(`SAML_JWT_SECRET must be at least ${MIN_SECRET_BYTES} bytes long.`);
    }
  }

  async verifyAccessToken(token: string): Promise<VerifiedIdentity> {
    if (!this.issuer || !this.audience || !this.sharedSecret) {
      throw new UnauthorizedException('SAML provider is not configured.');
    }

    let claims: Record<string, unknown>;
    try {
      const verified = await jwtVerify(token, new TextEncoder().encode(this.sharedSecret), {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['HS256', 'HS384', 'HS512'],
        // jose checks `exp` only if it is present; without it a copied token would work forever.
        requiredClaims: ['exp', 'iat'],
      });
      assertRecentlyIssued(verified.payload.iat);
      claims = verified.payload;
    } catch {
      throw new UnauthorizedException('SAML token validation failed.');
    }
    return identityFromClaims(claims);
  }
}
