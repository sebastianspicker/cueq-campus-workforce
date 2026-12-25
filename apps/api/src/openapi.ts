/** Builds the committed public API description from Nest metadata and security scheme declarations. */
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { API_VERSION } from './platform/api-version.js';
import { applyHrOpenApiContracts } from './platform/http/openapi/hr-contracts.js';

/** Produces the OpenAPI document used by runtime Swagger and contract export tooling. */
export function buildOpenApiDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('cueq API')
    .setDescription(
      'Integrated time-tracking, absence-management, and shift-planning API for a German university (NRW / TV-L)',
    )
    .setVersion(API_VERSION)
    .addTag('health', 'Health check endpoints')
    .addTag('auth', 'Authentication and identity endpoints')
    .addTag('dashboard', 'Employee dashboard endpoints')
    .addTag('bookings', 'Time booking endpoints')
    .addTag('absences', 'Absence and leave endpoints')
    .addTag('calendar', 'Team calendar endpoints')
    .addTag('roster', 'Shift planning endpoints')
    .addTag('workflows', 'Approval workflow endpoints')
    .addTag('oncall', 'On-call deployments and compliance endpoints')
    .addTag('closing', 'Monthly closing endpoints')
    .addTag('terminal-sync', 'Terminal offline sync endpoints')
    .addTag('hr-import', 'HR master data import endpoints')
    .addTag('policy', 'Policy catalog and introspection endpoints')
    .addTag('time-engine', 'Rule evaluation endpoints for breaks, rest, max-hours, and surcharges')
    .addTag('integrations', 'Event outbox and webhook delivery endpoints')
    .addTag('reports', 'Privacy-preserving aggregated reporting endpoints')
    .addBearerAuth()
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'x-integration-token',
        description: 'Deployment-injected shared token for terminal and HR machine endpoints',
      },
      'integration-token',
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  applyHrOpenApiContracts(document);
  addSignInErrors(document);
  return document;
}

/** The global guards can refuse every route that takes a bearer token. */
function addSignInErrors(document: OpenAPIObject) {
  const methods = ['get', 'post', 'put', 'patch', 'delete'] as const;
  for (const item of Object.values(document.paths))
    for (const operation of methods.map((method) => item[method])) {
      if (!operation?.security?.some((requirement) => 'bearer' in requirement)) continue;
      operation.responses['401'] ??= { description: 'Missing, invalid or expired bearer token' };
      operation.responses['403'] ??= { description: 'The signed-in person may not do this' };
    }
}
