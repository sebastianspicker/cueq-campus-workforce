/** Guards that `make dev` hands every documented setting to the applications, and nothing else. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const turbo = JSON.parse(read('turbo.json'));
const { env = [], passThroughEnv = [] } = turbo.tasks.dev;
const passed = [...turbo.globalEnv, ...env, ...passThroughEnv];

/** Variables from the application tables of the configuration guide. */
function documentedVariables() {
  const guide = read('docs/CONFIGURATION.md').split('## Command-line settings')[0];
  const names = [...guide.matchAll(/^(?:\| |- )`([A-Z][A-Z0-9_]+)`/gmu)].map((match) => match[1]);
  return names.filter((name) => name !== 'CUEQ_ENV_FILE');
}

test('the dev task passes every documented application variable', () => {
  const required = [
    ...documentedVariables(),
    'AUTH_PROVIDER',
    'AUTH_MODE',
    'OIDC_ISSUER_URL',
    'OIDC_CLIENT_ID',
    'SAML_ISSUER',
    'SAML_AUDIENCE',
    'SAML_JWT_SECRET',
    'WEBHOOK_SECRET_ENCRYPTION_KEY',
  ];
  assert.deepEqual(
    required.filter((name) => !passed.includes(name)),
    [],
  );
});

test('the dev task does not pass the whole environment', () => {
  assert.deepEqual(
    passed.filter((name: string) => name.includes('*')),
    [],
  );
});

test('the web build is rebuilt when the API origin changes', () => {
  assert.ok(turbo.tasks['@cueq/web#build'].env?.includes('CUEQ_API_ORIGIN'));
});
