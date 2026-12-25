import { lookup } from 'node:dns/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertWebhookTargetUrl, resolveWebhookDispatchTarget } from './webhook-url.js';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));

const lookupMock = vi.mocked(lookup);
const production = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

afterEach(() => {
  lookupMock.mockReset();
});

describe('webhook url validation', () => {
  it('rejects malformed urls and non-http protocols', () => {
    expect(() => assertWebhookTargetUrl('not a url', production)).toThrow(/valid absolute URL/iu);
    expect(() => assertWebhookTargetUrl('ftp://example.com/hook', production)).toThrow(
      /protocol must be http or https/iu,
    );
  });

  it('requires https in production unless private targets are allowed', () => {
    expect(() => assertWebhookTargetUrl('http://example.com/hook', production)).toThrow(
      /must use https in production/iu,
    );
    expect(
      assertWebhookTargetUrl('http://example.com/hook', {
        NODE_ENV: 'production',
        WEBHOOK_ALLOW_PRIVATE_TARGETS: 'true',
      } as NodeJS.ProcessEnv).hostname,
    ).toBe('example.com');
  });

  it('pins literal public addresses without a DNS lookup', async () => {
    const target = await resolveWebhookDispatchTarget('https://93.184.216.34/hook', production);
    expect(target).toMatchObject({ address: '93.184.216.34', family: 4 });
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it.each([
    ['NAT64 form of 169.254.169.254', '64:ff9b::a9fe:a9fe'],
    ['local NAT64 form of 10.0.0.1', '64:ff9b:1::a00:1'],
    ['6to4 form of 10.0.0.1', '2002:a00:1::'],
    ['Teredo', '2001:0:a00:1::1'],
    ['documentation', '3fff::1'],
    ['documentation', '2001:db8::1'],
    ['segment routing', '5f00::1'],
    ['mapped loopback', '::ffff:127.0.0.1'],
    ['mapped private address', '::ffff:a00:1'],
    ['loopback', '::1'],
    ['unique local', 'fd00::1'],
    ['link local', 'fe80::1'],
  ])('rejects %s (%s) as a literal address and as a DNS answer', async (_name, address) => {
    await expect(
      resolveWebhookDispatchTarget(`https://[${address}]/hook`, production),
    ).rejects.toThrow(/private network addresses|only to public network addresses/iu);
    lookupMock.mockResolvedValueOnce([{ address, family: 6 }] as never);
    await expect(
      resolveWebhookDispatchTarget('https://receiver.example/hook', production),
    ).rejects.toThrow(/only to public network addresses/iu);
  });

  it('accepts a global IPv6 address', async () => {
    await expect(
      resolveWebhookDispatchTarget('https://[2606:2800:220:1::1]/hook', production),
    ).resolves.toMatchObject({ address: '2606:2800:220:1::1', family: 6 });
  });

  it('fails closed on DNS errors and empty answers', async () => {
    lookupMock.mockRejectedValueOnce(new Error('ENOTFOUND'));
    await expect(
      resolveWebhookDispatchTarget('https://receiver.example/hook', production),
    ).rejects.toThrow(/DNS lookup failed/iu);
    lookupMock.mockResolvedValueOnce([] as never);
    await expect(
      resolveWebhookDispatchTarget('https://receiver.example/hook', production),
    ).rejects.toThrow(/returned no addresses/iu);
  });
});
