/** The committed API description covers what every handler takes and answers. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OpenAPIObject } from '@nestjs/swagger';
import type { OperationObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface.js';
import { describe, expect, it } from 'vitest';
import { PUBLIC_ROUTE_METADATA } from './platform/auth/decorators/public.decorator.js';
import { controllerRoutes } from './test-utils/controller-routes.js';

// `openapi:check` keeps this file equal to what the application generates.
const document = JSON.parse(
  readFileSync(resolve(__dirname, '../../../contracts/openapi/openapi.json'), 'utf8'),
) as OpenAPIObject;

const routes = controllerRoutes().map((route) => {
  const path = route.path.replace(/:(\w+)/g, '{$1}');
  const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  return {
    ...route,
    name: `${route.method} ${route.path}`,
    operation: document.paths[path]?.[method] as OperationObject,
    isPublic: Reflect.getMetadata(PUBLIC_ROUTE_METADATA, route.handler) === true,
  };
});

/** Success answers without a shared contract in `@cueq/contracts`, and why that is so. */
const WITHOUT_RESPONSE_SCHEMA = [
  // Operational status, no contract yet.
  'GET /health',
  'GET /health/ready',
  // File downloads.
  'GET /v1/closing-periods/:closingPeriodId/export-runs/:runId/artifact',
  'GET /v1/closing-periods/:closingPeriodId/export-runs/:runId/csv',
  // Machine endpoints and terminal batches, no contract yet.
  'GET /v1/hr/import-runs/:id',
  'GET /v1/terminal/health',
  'GET /v1/terminal/sync/batches/:id',
  'POST /v1/hr/import-runs',
  'POST /v1/terminal/batches',
  'POST /v1/terminal/batches/file',
  'POST /v1/terminal/heartbeats',
  'POST /v1/terminal/sync/batches',
  'POST /v1/terminal/sync/batches/file',
  // Small acknowledgements and the absence correction, no contract yet.
  'DELETE /v1/oncall/rotations/:id',
  'DELETE /v1/rosters/:id/shifts/:shiftId',
  'DELETE /v1/workflows/delegations/:id',
  'POST /v1/closing-periods/:id/corrections/absences',
];

/** A bare `{ type: 'object' }` is what Nest guesses when nothing was declared. */
function describesSuccess(operation: OperationObject, status: number) {
  const response = operation.responses[String(status)];
  if (!response || !('content' in response)) return false;
  const schemas = Object.values(response.content ?? {}).map((media) => media.schema ?? {});
  return schemas.some((schema) => JSON.stringify(schema) !== '{"type":"object"}');
}

describe('API description', () => {
  it('has an operation for every handler', () => {
    expect(routes.filter((route) => !route.operation).map((route) => route.name)).toEqual([]);
  });

  it('has a request body wherever a handler takes one', () => {
    const missing = routes.filter((route) => route.hasBody && !route.operation.requestBody);
    expect(missing.map((route) => route.name)).toEqual([]);
  });

  it('has the query parameters wherever a handler reads the query', () => {
    const missing = routes.filter((route) => {
      const names = (route.operation.parameters ?? []).flatMap((parameter) =>
        'in' in parameter && parameter.in === 'query' ? [parameter.name] : [],
      );
      return route.queries.some((name) =>
        typeof name === 'string' ? !names.includes(name) : names.length === 0,
      );
    });
    expect(missing.map((route) => route.name)).toEqual([]);
  });

  it('describes the success answer under the status the route sends', () => {
    const otherStatus = routes.filter((route) =>
      Object.keys(route.operation.responses).some(
        (status) => status.startsWith('2') && status !== String(route.status),
      ),
    );
    expect(otherStatus.map((route) => route.name)).toEqual([]);
    const missing = routes.filter((route) => !describesSuccess(route.operation, route.status));
    expect(missing.map((route) => route.name).sort()).toEqual([...WITHOUT_RESPONSE_SCHEMA].sort());
  });

  it('names the sign-in errors on exactly the routes that need a bearer token', () => {
    const wrong = routes.filter(({ operation, isPublic }) => {
      const bearer = operation.security?.some((requirement) => 'bearer' in requirement) ?? false;
      const errors = '401' in operation.responses && '403' in operation.responses;
      return bearer === isPublic || errors === isPublic;
    });
    expect(wrong.map((route) => route.name)).toEqual([]);
  });
});
