/** Order of everything that runs before a route handler; main.ts and the HTTP tests share it. */
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { buildCorsOptions } from './cors-options.js';
import { PrismaExceptionFilter } from './filters/prisma-exception.filter.js';
import {
  DEFAULT_JSON_LIMIT,
  LARGE_JSON_LIMIT,
  matchesDefaultJsonBody,
  matchesLargeJsonBody,
} from './json-body-limits.js';

/** Expects an app created with `bodyParser: false`. */
export function configureHttpBoundary(
  app: NestExpressApplication,
  assertLargeBodyCredentials: (request: Request) => Promise<void>,
): void {
  // Headers come first, so that a browser can also read the answer to a refused body.
  app.use(helmet());
  app.enableCors(buildCorsOptions());
  // Without this check, anyone could make the API parse 3 MB before the route refuses them.
  app.use((request: Request, _response: Response, next: NextFunction) => {
    if (!matchesLargeJsonBody(request)) {
      next();
      return;
    }
    assertLargeBodyCredentials(request).then(() => next(), next);
  });
  // Only the bulk import routes get 3 MB (documented 2 MB imports); body-parser skips already-parsed
  // requests, so the large-route parser must be registered first.
  app.useBodyParser('json', { limit: LARGE_JSON_LIMIT, type: matchesLargeJsonBody });
  app.useBodyParser('json', { limit: DEFAULT_JSON_LIMIT, type: matchesDefaultJsonBody });
  // Everything else, including server data that no longer fits its schema, is Nest's logged 500.
  app.useGlobalFilters(new PrismaExceptionFilter());
}
