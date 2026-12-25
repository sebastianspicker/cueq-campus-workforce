import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { webhookDeliveryRecord } from '../webhook-delivery.mapper.js';
import { postWebhook } from './webhook-http-client.js';
import { resolveWebhookDispatchTarget } from './webhook-url.js';

// The SSRF guard rejects loopback targets; this test needs a local server.
vi.mock('./webhook-url.js', () => ({
  resolveWebhookDispatchTarget: vi.fn(async (url: string) => ({
    url: new URL(url),
    address: '127.0.0.1',
    family: 4,
  })),
}));

let server: Server | undefined;

async function serve(status: number, body: string): Promise<string> {
  server = createServer((_req, res) => {
    res.statusCode = status;
    res.end(body);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

describe('postWebhook response cap', () => {
  it('keeps the real status and a truncated body when the reply exceeds the cap', async () => {
    const url = await serve(200, 'x'.repeat(9_000));
    const result = await postWebhook({
      url,
      headers: {},
      body: '{}',
      timeoutMs: 30_000,
      maxResponseBytes: 8_000,
    });
    expect(result.status).toBe(200);
    expect(Buffer.byteLength(result.body)).toBe(8_000);
  });
});

describe('postWebhook limits', () => {
  const input = { headers: {}, body: '{}', maxResponseBytes: 8_000 };

  async function listen(handler: RequestListener): Promise<string> {
    server = createServer(handler);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  }

  it.each([301, 302, 303, 307, 308])('sends no second request after a %i', async (status) => {
    const received: string[] = [];
    const url = await listen((request, response) => {
      received.push(request.url ?? '');
      response.writeHead(status, { location: '/elsewhere' }).end();
    });
    await expect(postWebhook({ ...input, url, timeoutMs: 30_000 })).rejects.toThrow(
      'Webhook receiver redirected; register the final URL.',
    );
    expect(received).toEqual(['/']);
  });

  it('applies one deadline to a slow response body', async () => {
    const url = await listen((_request, response) => {
      response.writeHead(200);
      const drip = setInterval(() => response.write('x'), 20);
      response.on('close', () => clearInterval(drip));
    });
    await expect(postWebhook({ ...input, url, timeoutMs: 150 })).rejects.toThrow(
      'Webhook request timed out.',
    );
  });

  it('applies it to the name lookup too', async () => {
    vi.mocked(resolveWebhookDispatchTarget).mockReturnValueOnce(new Promise(() => undefined));
    await expect(
      postWebhook({ ...input, url: 'http://slow.example/', timeoutMs: 50 }),
    ).rejects.toThrow('Webhook request timed out.');
  });
});

describe('webhookDeliveryRecord', () => {
  it('stores response bodies without NUL characters', () => {
    const record = webhookDeliveryRecord('e', 'ep', 1, 200, 'a\u0000b');
    expect(record.responseBody).toBe('ab');
  });
});
