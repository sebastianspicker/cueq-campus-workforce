import { UnauthorizedException } from '@nestjs/common';
import { SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SamlIdentityProviderAdapter } from './saml-identity-provider.adapter.js';

const secret = 'synthetic-secret-of-exactly-32-b';

function token(claims: Record<string, unknown> = {}) {
  return new SignJWT({ sub: 'E1', email: 'ada@example.test', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('https://bridge.example.test')
    .setAudience('cueq');
}
const sign = (jwt: SignJWT) => jwt.sign(new TextEncoder().encode(secret));

describe('SamlIdentityProviderAdapter', () => {
  beforeEach(() => {
    vi.stubEnv('SAML_ISSUER', 'https://bridge.example.test');
    vi.stubEnv('SAML_AUDIENCE', 'cueq');
    vi.stubEnv('SAML_JWT_SECRET', secret);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('accepts a short-lived token', async () => {
    const jwt = await sign(token().setIssuedAt().setExpirationTime('5m'));
    await expect(new SamlIdentityProviderAdapter().verifyAccessToken(jwt)).resolves.toMatchObject({
      subject: 'E1',
      email: 'ada@example.test',
    });
  });

  it('accepts a bridge clock that runs a few seconds ahead', async () => {
    const jwt = await sign(token().setIssuedAt('10s').setExpirationTime('5m'));
    await expect(new SamlIdentityProviderAdapter().verifyAccessToken(jwt)).resolves.toMatchObject({
      subject: 'E1',
    });
  });

  it.each([
    ['without exp', () => token().setIssuedAt()],
    ['without iat', () => token().setExpirationTime('5m')],
    ['issued in the future', () => token().setIssuedAt('5m').setExpirationTime('1h')],
    ['that has just expired', () => token().setIssuedAt('-5m').setExpirationTime('-1s')],
    ['issued more than 12 hours ago', () => token().setIssuedAt('-13h').setExpirationTime('1y')],
  ])('rejects a correctly signed token %s', async (_case, build) => {
    const jwt = await sign(build());
    await expect(new SamlIdentityProviderAdapter().verifyAccessToken(jwt)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('reads the subject from the configured claim', async () => {
    vi.stubEnv('AUTH_SUBJECT_CLAIM', 'staff_number');
    const jwt = await sign(
      token({ sub: 'uuid', staff_number: 'E1' }).setIssuedAt().setExpirationTime('5m'),
    );
    await expect(new SamlIdentityProviderAdapter().verifyAccessToken(jwt)).resolves.toMatchObject({
      subject: 'E1',
    });
  });

  it('refuses to start with a missing setting or a short secret without showing the value', () => {
    vi.stubEnv('SAML_AUDIENCE', ' ');
    expect(() => new SamlIdentityProviderAdapter().assertConfigured()).toThrow(/SAML_AUDIENCE/);

    vi.stubEnv('SAML_AUDIENCE', 'cueq');
    vi.stubEnv('SAML_JWT_SECRET', 'short');
    expect(() => new SamlIdentityProviderAdapter().assertConfigured()).toThrow(
      'SAML_JWT_SECRET must be at least 32 bytes long.',
    );
  });
});
