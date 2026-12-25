import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { AuthService } from './platform/auth/auth.service.js';
import { configureHttpBoundary } from './platform/http/configure-http-boundary.js';
import { resolveDevelopmentListenHost } from './platform/http/development-listen-host.js';
import {
  assertImportBodyCredentials,
  assertWebhookSecretEncryptionKey,
} from './modules/integrations/public.js';
import { isDevelopmentOrTest } from './platform/runtime-environment.js';
import { assertUtcSession } from './platform/assert-utc-session.js';
import { PrismaService } from './persistence/prisma.service.js';
import { buildOpenApiDocument } from './openapi.js';

async function bootstrap() {
  try {
    assertWebhookSecretEncryptionKey();
  } catch {
    // The shared check hides all details; operators need the name of the variable.
    throw new Error('WEBHOOK_SECRET_ENCRYPTION_KEY must be a 32-byte key in base64.');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  const auth = app.get(AuthService);
  configureHttpBoundary(app, (request) => assertImportBodyCredentials(request, auth));
  // Before listening, so that no request or startup job writes in a shifted time zone.
  await assertUtcSession(app.get(PrismaService), new Logger('Database'));
  // On SIGTERM, running requests finish and the database connections are closed.
  app.enableShutdownHooks();

  // Swagger routes bypass APP_GUARD, so documentation must only be mounted in development and test.
  if (isDevelopmentOrTest()) {
    const document = buildOpenApiDocument(app);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT ?? 3001;
  const host = resolveDevelopmentListenHost();
  if (host) {
    await app.listen(port, host);
  } else {
    await app.listen(port);
  }
  console.log(
    host ? `cueq API running on http://${host}:${port}` : `cueq API listening on port ${port}`,
  );
  if (isDevelopmentOrTest()) {
    console.log(`OpenAPI docs at http://${host}:${port}/api/docs`);
  }
}

bootstrap().catch((error: unknown) => {
  new Logger('Bootstrap').error(
    'The API could not start.',
    error instanceof Error ? error.stack : undefined,
  );
  process.exit(1);
});
