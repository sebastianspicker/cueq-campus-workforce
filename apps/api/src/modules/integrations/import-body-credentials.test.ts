import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { assertImportBodyCredentials } from './import-body-credentials.js';

describe('import body credentials', () => {
  it('needs the HR token for the HR import and does not accept a bearer token there', async () => {
    const auth = { verifyToken: vi.fn() };
    const path = '/V1/HR/import-runs/';
    await expect(
      assertImportBodyCredentials({ path, headers: { authorization: 'Bearer x' } }, auth),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      assertImportBodyCredentials(
        { path, headers: { 'x-integration-token': 'dev-hr-token' } },
        auth,
      ),
    ).resolves.toBeUndefined();
    expect(auth.verifyToken).not.toHaveBeenCalled();
  });

  it('needs the terminal token for batches a gateway sends', async () => {
    const auth = { verifyToken: vi.fn() };
    const path = '/v1/Terminal/batches/file';
    for (const token of [undefined, 'dev-hr-token']) {
      await expect(
        assertImportBodyCredentials(
          { path, headers: { authorization: 'Bearer x', 'x-integration-token': token } },
          auth,
        ),
      ).rejects.toThrow(ForbiddenException);
    }
    await assertImportBodyCredentials(
      { path, headers: { 'x-integration-token': 'dev-terminal-token' } },
      auth,
    );
    expect(auth.verifyToken).not.toHaveBeenCalled();
  });

  it('needs a verified bearer token for terminal batches', async () => {
    const auth = { verifyToken: vi.fn().mockRejectedValue(new UnauthorizedException()) };
    const path = '/v1/terminal/sync/batches';
    await expect(assertImportBodyCredentials({ path, headers: {} }, auth)).rejects.toThrow(
      'Missing Bearer token.',
    );
    await expect(
      assertImportBodyCredentials({ path, headers: { authorization: 'Bearer x' } }, auth),
    ).rejects.toThrow(UnauthorizedException);
    expect(auth.verifyToken).toHaveBeenCalledWith('x');
  });
});
