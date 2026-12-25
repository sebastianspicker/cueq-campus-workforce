import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHrMasterProvider } from './create-hr-master-provider.js';
import { StubHrMasterProvider } from './hr-master-provider.port.js';
import { HttpHrMasterProvider } from './http-hr-master-provider.adapter.js';

describe('HR provider mode', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['', StubHrMasterProvider],
    ['stub', StubHrMasterProvider],
    ['HTTP ', HttpHrMasterProvider],
  ])('reads "%s"', (mode, provider) => {
    vi.stubEnv('HR_PROVIDER_MODE', mode);
    expect(createHrMasterProvider()).toBeInstanceOf(provider);
  });

  it('lets the stub answer 503 outside development and test', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await expect(new StubHrMasterProvider().fetchMasterRecords()).rejects.toMatchObject({
      status: 503,
    });
  });

  it('refuses an unknown mode without repeating it', () => {
    vi.stubEnv('HR_PROVIDER_MODE', 'https');
    expect(() => createHrMasterProvider()).toThrow(
      'Unsupported HR_PROVIDER_MODE value. Expected one of: stub, http.',
    );
  });
});
