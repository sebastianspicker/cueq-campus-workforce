/** Startup checks for sign-in settings; messages name the variable and never its value. */
import { isDevelopmentOrTest } from '../runtime-environment.js';

/** Stops the start when a setting of the selected identity provider is missing or blank. */
export function assertSettings(provider: string, settings: Record<string, string | undefined>) {
  const missing = Object.entries(settings)
    .filter(([, value]) => !value?.trim())
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`Incomplete ${provider} configuration: set ${missing.join(' and ')}.`);
  }
}

/** Signing keys fetched over plain HTTP could be replaced on the way, so production needs HTTPS. */
export function identityProviderUrl(name: string, value: string): URL {
  if (!URL.canParse(value)) throw new Error(`${name} is not a valid URL.`);
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isDevelopmentOrTest())) {
    throw new Error(`${name} must use HTTPS outside development and test.`);
  }
  return url;
}
