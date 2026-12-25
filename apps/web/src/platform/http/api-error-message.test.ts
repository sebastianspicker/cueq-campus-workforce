import { describe, expect, it, vi } from 'vitest';
import { ApiContractError, ApiNetworkError, ApiRequestError } from './api-client-errors';
import { describeApiError } from './api-error-message';
import { createApiRequest } from './api-request';

const t = (key: string) => key;
const payload = (code: string | undefined, message = 'English detail') =>
  ({ code, message }) as never;

describe('error sentences', () => {
  it.each([
    [409, 'CLOSING_PERIOD_LOCKED', 'codes.CLOSING_PERIOD_LOCKED.'],
    [409, 'PERSON_WRITE_IN_PROGRESS', 'codes.writeInProgress.'],
    [409, 'ASSIGNMENT_CHANGED', 'codes.changedConcurrently.'],
    [400, undefined, 'status.badRequest: English detail'],
    [409, 'SOMETHING_NEW', 'status.conflict: English detail'],
    [403, undefined, 'status.forbidden.'],
    [500, undefined, 'status.server.'],
  ])('describes %i %s', (status, code, text) => {
    expect(describeApiError(t, status, payload(code))).toBe(text);
  });
});

describe('failed requests', () => {
  const texts = {
    response: (status: number) => `status ${status}`,
    network: 'offline',
    contract: 'contract',
  };
  const request = (answer: () => Promise<Response>) => {
    vi.stubGlobal('window', { location: { origin: 'https://cueq.example' } });
    vi.stubGlobal('fetch', answer);
    return createApiRequest(
      '/api',
      '',
      texts,
    )('/v1/me', {
      parse: () => {
        throw new Error('Invalid cuid');
      },
    });
  };

  it('always carry a localized sentence', async () => {
    await expect(request(() => Promise.reject(new TypeError('Failed to fetch')))).rejects.toEqual(
      new ApiNetworkError('offline'),
    );
    await expect(request(async () => Response.json({ id: 1 }))).rejects.toMatchObject({
      name: ApiContractError.name,
      message: 'contract',
    });
    await expect(
      request(async () => Response.json({ message: 'x' }, { status: 409 })),
    ).rejects.toBeInstanceOf(ApiRequestError);
  });

  it('pass on an aborted request unchanged', async () => {
    const aborted = new DOMException('stopped', 'AbortError');
    await expect(request(() => Promise.reject(aborted))).rejects.toBe(aborted);
  });
});
