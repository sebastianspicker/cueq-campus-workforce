import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OidcIdentityProviderAdapter } from './oidc-identity-provider.adapter.js';

const issuer = 'https://login.example.test/tenant';
const metadataUrl = `${issuer}/.well-known/openid-configuration`;
const keysUrl = 'https://keys.example.test/jwks';

let privateKey: CryptoKey;
let publicJwk: JWK;

function stubFetch(responses: Record<string, unknown>) {
  const fetchStub = vi.fn(async (input: string | URL) => {
    const url = String(input);
    if (!(url in responses)) throw new TypeError('fetch failed');
    return Response.json(responses[url]);
  });
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
}

const provider = () =>
  stubFetch({
    [metadataUrl]: { issuer, jwks_uri: keysUrl },
    [keysUrl]: { keys: [publicJwk] },
  });

function token(claims: Record<string, unknown> = {}, expires: string | null = '5m') {
  const jwt = new SignJWT({ sub: 'uuid', email: 'ada@example.test', ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
    .setIssuer(issuer)
    .setAudience('cueq');
  if (expires) jwt.setExpirationTime(expires);
  return jwt.sign(privateKey);
}

describe('OidcIdentityProviderAdapter', () => {
  beforeAll(async () => {
    const pair = await generateKeyPair('ES256');
    privateKey = pair.privateKey;
    publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' };
  });
  beforeEach(() => {
    vi.stubEnv('OIDC_ISSUER_URL', issuer);
    vi.stubEnv('OIDC_CLIENT_ID', 'cueq');
    vi.stubEnv('OIDC_JWKS_URI', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('loads the keys from the address in the issuer metadata and reads the metadata once', async () => {
    const fetchStub = provider();
    const adapter = new OidcIdentityProviderAdapter();
    await expect(adapter.verifyAccessToken(await token())).resolves.toMatchObject({
      subject: 'uuid',
    });
    await adapter.verifyAccessToken(await token());
    expect(fetchStub.mock.calls.map(([url]) => String(url))).toEqual([metadataUrl, keysUrl]);
  });

  it('uses OIDC_JWKS_URI instead of the metadata', async () => {
    vi.stubEnv('OIDC_JWKS_URI', keysUrl);
    const fetchStub = provider();
    await new OidcIdentityProviderAdapter().verifyAccessToken(await token());
    expect(fetchStub.mock.calls.map(([url]) => String(url))).toEqual([keysUrl]);
  });

  it('reads the subject from AUTH_SUBJECT_CLAIM and refuses a value that is not text', async () => {
    vi.stubEnv('AUTH_SUBJECT_CLAIM', 'staff_number');
    provider();
    const adapter = new OidcIdentityProviderAdapter();
    await expect(
      adapter.verifyAccessToken(await token({ staff_number: 'E1' })),
    ).resolves.toMatchObject({ subject: 'E1' });
    for (const staff_number of [undefined, '', 17, ['E1']]) {
      await expect(adapter.verifyAccessToken(await token({ staff_number }))).rejects.toThrow(
        /"staff_number"/,
      );
    }
  });

  it('answers 401 for a bad token', async () => {
    provider();
    const adapter = new OidcIdentityProviderAdapter();
    for (const bad of [await token({}, null), await token({}, '-1m'), 'not-a-token']) {
      await expect(adapter.verifyAccessToken(bad)).rejects.toThrow(UnauthorizedException);
    }
  });

  it('answers 503 while the keys cannot be loaded and recovers afterwards', async () => {
    const adapter = new OidcIdentityProviderAdapter();
    stubFetch({});
    await expect(adapter.verifyAccessToken(await token())).rejects.toThrow(
      ServiceUnavailableException,
    );
    stubFetch({ [metadataUrl]: { issuer, jwks_uri: keysUrl } });
    await expect(adapter.verifyAccessToken(await token())).rejects.toThrow(
      ServiceUnavailableException,
    );
    provider();
    await expect(adapter.verifyAccessToken(await token())).resolves.toBeDefined();
  });

  it('does not trust metadata of another issuer', async () => {
    stubFetch({
      [metadataUrl]: { issuer: 'https://other.example.test', jwks_uri: keysUrl },
      [keysUrl]: { keys: [publicJwk] },
    });
    await expect(
      new OidcIdentityProviderAdapter().verifyAccessToken(await token()),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('refuses to start without complete HTTPS settings', () => {
    vi.stubEnv('OIDC_CLIENT_ID', '');
    expect(() => new OidcIdentityProviderAdapter().assertConfigured()).toThrow(/OIDC_CLIENT_ID/);

    vi.stubEnv('OIDC_CLIENT_ID', 'cueq');
    vi.stubEnv('OIDC_JWKS_URI', 'no-url');
    expect(() => new OidcIdentityProviderAdapter().assertConfigured()).toThrow(
      'OIDC_JWKS_URI is not a valid URL.',
    );

    vi.stubEnv('OIDC_JWKS_URI', 'http://keys.example.test/jwks');
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => new OidcIdentityProviderAdapter().assertConfigured()).toThrow(/must use HTTPS/);
  });
});
