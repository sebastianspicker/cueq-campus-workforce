/** Version of the API package, for the health endpoints and the API description alike. */
import { readFileSync } from 'node:fs';

// The relative path is the same from src/ and dist/.
const packageJson = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');

export const API_VERSION = (JSON.parse(packageJson) as { version: string }).version;
