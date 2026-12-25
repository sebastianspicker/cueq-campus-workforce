/** Low-level webhook transport: one request to a checked address, without redirects or a proxy. */
import { request as requestHttp } from 'node:http';
import type { IncomingMessage, RequestOptions } from 'node:http';
import { request as requestHttps } from 'node:https';
import { resolveWebhookDispatchTarget } from './webhook-url.js';

/** Sanitized response metadata returned to webhook delivery code. */
export interface WebhookHttpResponse {
  status: number;
  body: string;
}

/** One delivery; the timeout covers name lookup, request and response together. */
export interface WebhookHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
  maxResponseBytes: number;
}

function responseBody(response: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      finish();
    };

    response.on('data', (value: Buffer | string) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      const remaining = maxBytes - receivedBytes;
      receivedBytes += chunk.length;
      if (receivedBytes > maxBytes) {
        // The status is already known; keep the truncated body instead of failing a delivered webhook.
        chunks.push(chunk.subarray(0, remaining));
        settle(() => resolve(Buffer.concat(chunks).toString('utf8')));
        response.destroy();
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => settle(() => resolve(Buffer.concat(chunks).toString('utf8'))));
    response.on('aborted', () =>
      settle(() => reject(new Error('Webhook response was interrupted.'))),
    );
    response.on('error', (error) => settle(() => reject(error)));
  });
}

function pinnedLookup(address: string, family: 4 | 6): RequestOptions['lookup'] {
  return (_hostname, _options, callback) => callback(null, address, family);
}

/** Posts a webhook to the address that passed the check, so a second DNS answer changes nothing. */
export async function postWebhook(input: WebhookHttpRequest): Promise<WebhookHttpResponse> {
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const timedOut = new Promise<never>((_resolve, reject) => {
    timeout.addEventListener('abort', () => reject(new Error('Webhook request timed out.')), {
      once: true,
    });
  });
  return Promise.race([deliver(input, timeout), timedOut]);
}

async function deliver(
  input: WebhookHttpRequest,
  signal: AbortSignal,
): Promise<WebhookHttpResponse> {
  const target = await resolveWebhookDispatchTarget(input.url);
  signal.throwIfAborted();
  const requestFn = target.url.protocol === 'https:' ? requestHttps : requestHttp;

  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = requestFn(
      target.url,
      {
        method: 'POST',
        headers: { ...input.headers, Host: target.url.host },
        // The global agent may use a proxy from the environment, which would look the name up again.
        agent: false,
        lookup: pinnedLookup(target.address, target.family),
        family: target.family,
        servername: target.url.hostname,
        signal,
      },
      resolve,
    );
    request.once('error', reject);
    request.end(input.body);
  });

  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400) {
    // Following it would hand body and signature to a host nobody registered.
    response.destroy();
    throw new Error('Webhook receiver redirected; register the final URL.');
  }
  return { status, body: await responseBody(response, input.maxResponseBytes) };
}
