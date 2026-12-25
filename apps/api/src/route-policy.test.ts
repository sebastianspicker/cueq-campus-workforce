/** Which routes are public and which roles they allow. A changed right shows in route-matrix.txt. */
import { describe, expect, it } from 'vitest';
import { controllerRoutes } from './test-utils/controller-routes.js';
import { AUTHENTICATED_ROUTE_METADATA } from './platform/auth/decorators/authenticated.decorator.js';
import { PUBLIC_ROUTE_METADATA } from './platform/auth/decorators/public.decorator.js';
import { ALLOWED_ROLES_METADATA } from './platform/auth/decorators/roles.decorator.js';

/** The policies the guards find on a handler, read the way the guards read them. */
const routes = controllerRoutes().map((route) => {
  const read = (key: string): unknown =>
    Reflect.getMetadata(key, route.handler) ?? Reflect.getMetadata(key, route.controller);
  const roles = read(ALLOWED_ROLES_METADATA) as string[] | undefined;
  const policies = [
    ...(read(PUBLIC_ROUTE_METADATA) === true ? ['public'] : []),
    ...(roles?.length ? [roles.join(', ')] : []),
    // The roles guard looks for this one on the handler only.
    ...(Reflect.getMetadata(AUTHENTICATED_ROUTE_METADATA, route.handler) === true
      ? ['authenticated']
      : []),
  ];
  return { name: `${route.method} ${route.path}`, path: route.path, policies };
});

describe('route policy', () => {
  it('gives every handler exactly one policy', () => {
    expect(routes.filter((route) => route.policies.length !== 1)).toEqual([]);
  });

  it('opens only the health check and the machine endpoints without a sign-in', () => {
    const open = routes.filter((route) => route.policies.includes('public'));
    expect(open.map((route) => route.name).sort()).toEqual([
      // The machine endpoints check their integration token in the service.
      'GET /health',
      'GET /v1/hr/import-runs/:id',
      'GET /v1/terminal/health',
      'POST /v1/hr/import-runs',
      'POST /v1/terminal/batches',
      'POST /v1/terminal/batches/file',
      'POST /v1/terminal/heartbeats',
    ]);
  });

  it('allows each route exactly what the matrix says', async () => {
    const matrix = [...routes]
      .sort((a, b) => a.path.localeCompare(b.path, 'en') || a.name.localeCompare(b.name, 'en'))
      .map((route) => `${route.name}  ->  ${route.policies.join(' + ')}\n`)
      .join('');
    await expect(matrix).toMatchFileSnapshot('./route-matrix.txt');
  });
});
