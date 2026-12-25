/** Selects the configured identity-provider adapter and forbids mock authentication in production. */
import { Inject, Injectable } from '@nestjs/common';
import type { VerifiedIdentity } from './auth.types.js';
import type { IdentityProviderPort } from './identity-provider.port.js';
import { MockIdentityProviderAdapter } from './mock-identity-provider.adapter.js';
import { OidcIdentityProviderAdapter } from './oidc-identity-provider.adapter.js';
import { SamlIdentityProviderAdapter } from './saml-identity-provider.adapter.js';
import { isDevelopmentOrTest } from '../runtime-environment.js';

type AuthProviderKind = 'mock' | 'oidc' | 'saml';

// Maps, because a plain object would also find inherited names such as `constructor`.
const AUTH_PROVIDER_KINDS = new Map<string, AuthProviderKind>([
  ['mock', 'mock'],
  ['oidc', 'oidc'],
  ['saml', 'saml'],
]);
const LEGACY_AUTH_MODES = new Map<string, AuthProviderKind>([
  ['mock', 'mock'],
  ['oidc', 'oidc'],
]);

function selectedAuthProviderKind(environment: NodeJS.ProcessEnv): AuthProviderKind {
  const authProvider = (environment.AUTH_PROVIDER ?? '').trim().toLowerCase();
  if (authProvider) {
    const providerKind = AUTH_PROVIDER_KINDS.get(authProvider);
    if (providerKind) return providerKind;
    throw new Error('Unsupported AUTH_PROVIDER value. Expected one of: mock, oidc, saml.');
  }

  const authMode = (environment.AUTH_MODE ?? '').trim().toLowerCase();
  if (authMode) {
    const providerKind = LEGACY_AUTH_MODES.get(authMode);
    if (providerKind) return providerKind;
    throw new Error('Unsupported AUTH_MODE value. Expected one of: mock, oidc.');
  }
  if (environment.OIDC_ISSUER_URL) return 'oidc';
  if (isDevelopmentOrTest(environment)) return 'mock';
  throw new Error('AUTH_PROVIDER is required (oidc or saml) outside development and test.');
}

function identityProviderForKind(
  providerKind: AuthProviderKind,
  oidcProvider: OidcIdentityProviderAdapter,
  samlProvider: SamlIdentityProviderAdapter,
): IdentityProviderPort {
  if (providerKind === 'oidc') return oidcProvider;
  if (providerKind === 'saml') return samlProvider;
  if (providerKind === 'mock') return new MockIdentityProviderAdapter();
  throw new Error('Unsupported identity provider.');
}

/** Central credential-verification service used by the HTTP authentication guard. */
@Injectable()
export class AuthService {
  private readonly identityProvider: IdentityProviderPort;

  constructor(
    @Inject(OidcIdentityProviderAdapter) oidcProvider: OidcIdentityProviderAdapter,
    @Inject(SamlIdentityProviderAdapter) samlProvider: SamlIdentityProviderAdapter,
  ) {
    const providerKind = selectedAuthProviderKind(process.env);
    this.identityProvider = identityProviderForKind(providerKind, oidcProvider, samlProvider);
    this.identityProvider.assertConfigured();
  }

  verifyToken(token: string): Promise<VerifiedIdentity> {
    return this.identityProvider.verifyAccessToken(token);
  }
}
