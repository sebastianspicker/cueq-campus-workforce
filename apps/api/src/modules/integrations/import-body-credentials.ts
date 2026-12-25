/** Credential check for bulk import bodies, made before the body is read. */
import type { IncomingHttpHeaders } from 'node:http';
import type { AuthService } from '../../platform/auth/auth.service.js';
import { bearerToken } from '../../platform/auth/bearer-token.js';
import { assertIntegrationToken } from './credentials/integration-token.js';

/** The route repeats its own full check; this one only decides whether the body is worth parsing. */
export async function assertImportBodyCredentials(
  request: { path: string; headers: IncomingHttpHeaders },
  auth: Pick<AuthService, 'verifyToken'>,
): Promise<void> {
  const path = request.path.toLowerCase();
  const token = request.headers['x-integration-token'];
  if (path.startsWith('/v1/hr/import-runs')) {
    assertIntegrationToken(token, 'HR_IMPORT_TOKEN', 'dev-hr-token');
    return;
  }
  if (path.startsWith('/v1/terminal/batches')) {
    assertIntegrationToken(token, 'TERMINAL_GATEWAY_TOKEN', 'dev-terminal-token');
    return;
  }
  await auth.verifyToken(bearerToken(request.headers));
}
