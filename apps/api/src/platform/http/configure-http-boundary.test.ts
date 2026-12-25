import { request } from 'node:http';
import { duplexPair } from 'node:stream';
import { text } from 'node:stream/consumers';
import { Body, Controller, Get, Logger, Module, Post, UnauthorizedException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma } from '@cueq/database';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureHttpBoundary } from './configure-http-boundary.js';

const origin = 'https://cueq.example.test';
let failure: unknown;

@Controller()
class ProbeController {
  @Get('fail')
  fail() {
    throw failure;
  }

  @Post('v1/hr/import-runs')
  importRun(@Body() body: { csv: string }) {
    return { length: body.csv.length };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

const databaseError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('secret table name', { code, clientVersion: 'test' });

let app: NestExpressApplication;

/** One real HTTP exchange over an in-memory connection, independent of the network stack. */
function send(path: string, options: { headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; text: string }>(
    (resolve, reject) => {
      const { headers, body } = options;
      const [client, server] = duplexPair();
      app.getHttpServer().emit('connection', server);
      const outgoing = request(
        {
          createConnection: () => client,
          path,
          method: body === undefined ? 'GET' : 'POST',
          headers,
        },
        (response) => {
          text(response).then(
            (content) =>
              resolve({
                status: response.statusCode ?? 0,
                headers: response.headers,
                text: content,
              }),
            reject,
          );
        },
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    },
  );
}

describe('HTTP boundary order', () => {
  const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

  beforeAll(async () => {
    vi.stubEnv('CORS_ORIGINS', origin);
    app = await NestFactory.create<NestExpressApplication>(ProbeModule, {
      bodyParser: false,
      logger: ['error'],
    });
    configureHttpBoundary(app, async (request) => {
      if (request.headers['x-integration-token'] !== 'valid') throw new UnauthorizedException();
    });
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
    log.mockRestore();
  });
  beforeEach(() => log.mockClear());

  it.each([
    ['P2002', 409, { code: 'RECORD_ALREADY_EXISTS' }],
    ['P2025', 404, {}],
    ['P2034', 409, { code: 'WRITE_CONFLICT', retryable: true }],
    ['P2028', 503, { code: 'DATABASE_BUSY', retryable: true }],
    ['P9999', 500, {}],
  ])('answers database error %s with %i', async (code, status, body) => {
    failure = databaseError(code);
    const response = await send('/fail');
    expect(response.status).toBe(status);
    expect(JSON.parse(response.text)).toMatchObject({ statusCode: status, ...body });
    expect(response.text).not.toContain('secret table name');
  });

  it('reports broken server data as a logged server error', async () => {
    failure = z.object({ internalField: z.string() }).safeParse({}).error;
    const response = await send('/fail');
    expect(response.status).toBe(500);
    expect(response.text).not.toContain('internalField');
    expect(log).toHaveBeenCalledTimes(1);
  });

  const post = (path: string, body: string, headers: Record<string, string> = {}) =>
    send(path, { headers: { origin, 'content-type': 'application/json', ...headers }, body });

  it('lets an allowed browser origin read why its body was refused', async () => {
    const oversized = await post('/other', JSON.stringify({ text: 'a'.repeat(200_000) }));
    expect(oversized.status).toBe(413);
    expect(oversized.headers['access-control-allow-origin']).toBe(origin);
    const malformed = await post('/other', '{');
    expect(malformed.status).toBe(400);
    expect(malformed.headers['access-control-allow-origin']).toBe(origin);
  });

  it('checks the credentials of an import before it parses the body', async () => {
    // Malformed JSON would answer 400 if the parser ran first.
    expect((await post('/v1/hr/import-runs', '{')).status).toBe(401);

    const body = JSON.stringify({ csv: 'a'.repeat(200_000) });
    const accepted = await post('/v1/hr/import-runs', body, { 'x-integration-token': 'valid' });
    expect(accepted.status).toBe(201);
    expect(JSON.parse(accepted.text)).toEqual({ length: 200_000 });
  });
});
