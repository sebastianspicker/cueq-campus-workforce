import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthGuard } from './auth.guard.js';

function createContext(request: {
  headers: Record<string, string | string[] | undefined>;
}): ExecutionContext {
  return {
    getClass: () => AuthGuard,
    getHandler: () => AuthGuard,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** A guard whose token is valid and whose person comes from the given fake. */
function guardWith(prisma: unknown, audit: unknown = {}) {
  return new AuthGuard(
    { getAllAndOverride: () => false } as never,
    {
      verifyToken: async () => ({ subject: 'E1', email: 'ada@example.test', claims: {} }),
    } as never,
    prisma as never,
    audit as never,
  );
}
const signedIn = () => createContext({ headers: { authorization: 'Bearer token' } });

describe('AuthGuard', () => {
  it('answers 503 instead of 401 when the database does not answer', async () => {
    const guard = guardWith({
      person: { findUnique: vi.fn().mockRejectedValue(new Error('connection refused')) },
    });
    await expect(guard.canActivate(signedIn())).rejects.toThrow(ServiceUnavailableException);
  });

  it('attaches the employee role to former staff', async () => {
    const guard = guardWith({
      person: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'p1',
          email: 'Ada@Example.test',
          role: 'HR',
          employmentAssignments: [],
        }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
    });
    const request: Parameters<typeof createContext>[0] & { user?: unknown } = {
      headers: { authorization: 'Bearer token' },
    };
    await guard.canActivate(createContext(request));
    expect(request.user).toMatchObject({ personId: 'p1', role: 'EMPLOYEE' });
  });

  it.each([
    ['records a different e-mail address once a day', null, 1],
    ['does not record it again on the same day', { id: 'entry-1' }, 0],
  ])('%s and lets the person in', async (_name, recorded, entries) => {
    const appendAudit = vi.fn();
    const person = {
      id: 'p1',
      email: 'ada.new@example.test',
      role: 'EMPLOYEE',
      employmentAssignments: [],
    };
    const guard = guardWith(
      {
        person: { findUnique: vi.fn().mockResolvedValue(person) },
        auditEntry: { findFirst: vi.fn().mockResolvedValue(recorded) },
      },
      { appendAudit },
    );
    await expect(guard.canActivate(signedIn())).resolves.toBe(true);
    expect(appendAudit).toHaveBeenCalledTimes(entries);
    expect(JSON.stringify(appendAudit.mock.calls)).not.toContain('@example.test');
  });

  it('answers 401 for a person that does not exist', async () => {
    const guard = guardWith({ person: { findUnique: vi.fn().mockResolvedValue(null) } });
    await expect(guard.canActivate(signedIn())).rejects.toThrow(UnauthorizedException);
  });

  it('rejects oversized bearer tokens before verification', async () => {
    const verifyToken = vi.fn();
    const guard = new AuthGuard(
      {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as never,
      {
        verifyToken,
      } as never,
      {} as never,
      {} as never,
    );

    const oversized = `Bearer ${'a'.repeat(8193)}`;
    await expect(
      guard.canActivate(
        createContext({
          headers: {
            authorization: oversized,
          },
        }),
      ),
    ).rejects.toThrowError(UnauthorizedException);
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('rejects malformed bearer tokens containing control characters', async () => {
    const verifyToken = vi.fn();
    const guard = new AuthGuard(
      {
        getAllAndOverride: vi.fn().mockReturnValue(false),
      } as never,
      {
        verifyToken,
      } as never,
      {} as never,
      {} as never,
    );

    await expect(
      guard.canActivate(
        createContext({
          headers: {
            authorization: 'Bearer valid-token\u0000',
          },
        }),
      ),
    ).rejects.toThrowError(UnauthorizedException);
    expect(verifyToken).not.toHaveBeenCalled();
  });
});
