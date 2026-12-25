import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthService } from './auth.service.js';
import { OidcIdentityProviderAdapter } from './oidc-identity-provider.adapter.js';
import { SamlIdentityProviderAdapter } from './saml-identity-provider.adapter.js';

const ready = { assertConfigured: () => undefined };
const oidc = ready as unknown as OidcIdentityProviderAdapter;
const saml = ready as unknown as SamlIdentityProviderAdapter;
const savedEnv = { ...process.env };

function configure(values: Record<string, string | undefined>) {
  for (const key of ['NODE_ENV', 'AUTH_PROVIDER', 'AUTH_MODE', 'OIDC_ISSUER_URL']) {
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
}

describe('AuthService provider selection', () => {
  beforeEach(() => configure({}));
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('fails closed when NODE_ENV is unset and no provider is configured', () => {
    expect(() => new AuthService(oidc, saml)).toThrow(/AUTH_PROVIDER is required/);
  });

  it('rejects the mock provider outside development and test', () => {
    configure({ NODE_ENV: 'staging', AUTH_PROVIDER: 'mock' });
    expect(() => new AuthService(oidc, saml)).toThrow(/mock auth provider is disabled/);
  });

  it('allows explicit mock in development', () => {
    configure({ NODE_ENV: 'development', AUTH_PROVIDER: 'mock' });
    expect(() => new AuthService(oidc, saml)).not.toThrow();
  });

  it('defaults to mock in test', async () => {
    configure({ NODE_ENV: 'test' });
    const service = new AuthService(oidc, saml);
    await expect(service.verifyToken('employee-token')).resolves.toMatchObject({
      subject: expect.any(String),
    });
  });

  it('accepts oidc in production', () => {
    configure({ NODE_ENV: 'production', AUTH_PROVIDER: 'oidc' });
    expect(() => new AuthService(oidc, saml)).not.toThrow();
  });

  it('refuses to start when a setting of the selected provider is missing', () => {
    configure({
      NODE_ENV: 'production',
      AUTH_PROVIDER: 'saml',
      SAML_ISSUER: 'https://bridge.example.test',
      SAML_AUDIENCE: '',
      SAML_JWT_SECRET: 'synthetic-secret-of-exactly-32-b',
    });
    expect(() => new AuthService(oidc, new SamlIdentityProviderAdapter())).toThrow(
      'Incomplete SAML configuration: set SAML_AUDIENCE.',
    );
    configure({ NODE_ENV: 'production', AUTH_PROVIDER: 'oidc', OIDC_CLIENT_ID: 'cueq' });
    expect(() => new AuthService(new OidcIdentityProviderAdapter(), saml)).toThrow(
      'Incomplete OIDC configuration: set OIDC_ISSUER_URL.',
    );
  });

  it.each(['constructor', '__proto__', 'toString', 'ldap'])(
    'refuses the unknown provider name %s without repeating it',
    (name) => {
      configure({ NODE_ENV: 'production', AUTH_PROVIDER: name });
      expect(() => new AuthService(oidc, saml)).toThrow(
        'Unsupported AUTH_PROVIDER value. Expected one of: mock, oidc, saml.',
      );
      configure({ NODE_ENV: 'production', AUTH_MODE: name });
      expect(() => new AuthService(oidc, saml)).toThrow(/Unsupported AUTH_MODE value/);
    },
  );
});
