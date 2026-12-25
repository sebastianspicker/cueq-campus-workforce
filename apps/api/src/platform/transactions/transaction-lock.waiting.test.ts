import { Prisma } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { lockPersonWritesWaiting } from './transaction-lock.helper.js';

const databaseError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(`Raw query failed. Code: ${code}`, {
    code: 'P2010',
    clientVersion: 'test',
    meta: { code },
  });
const failing = (error: Error) => ({
  $executeRaw: vi.fn(),
  $queryRaw: vi.fn().mockRejectedValue(error),
});

describe('waiting for person locks', () => {
  it.each([
    ['stays busy', '55P03'],
    ['ends in a deadlock', '40P01'],
  ])(
    'answers a lock that %s with a retryable conflict without database text',
    async (_case, code) => {
      await expect(
        lockPersonWritesWaiting(failing(databaseError(code)) as never, ['a']),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'PERSON_WRITE_IN_PROGRESS',
          message: expect.not.stringContaining('Raw query'),
          retryable: true,
        },
      });
    },
  );

  it('passes every other database error on', async () => {
    const error = databaseError('42601');
    await expect(lockPersonWritesWaiting(failing(error) as never, ['a'])).rejects.toBe(error);
  });
});
