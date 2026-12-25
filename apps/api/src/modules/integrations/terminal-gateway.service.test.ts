import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { importTerminalBatch } from './terminal-batch-import.helper.js';
import { TerminalGatewayService } from './terminal-gateway.service.js';

vi.mock('./terminal-batch-import.helper.js', () => ({ importTerminalBatch: vi.fn() }));

const imported = {
  batchId: 'batch-1',
  created: 1,
  conflictFlags: [
    { personId: 'p1', startTime: '2026-03-02T07:00:00.000Z', type: 'UNKNOWN_PERSON' },
  ],
  absenceNotices: [{ personId: 'p2', startTime: '2026-03-02T07:00:00.000Z', absenceType: 'SICK' }],
};
const batch = { terminalId: 't1', records: [] };
const file = {
  terminalId: 't1',
  csv: 'personExternalId,timeTypeCode,startTime\nE1,WORK,2026-03-02T07:00:00Z',
};
const service = () =>
  new TerminalGatewayService({} as never, {} as never, {} as never, {} as never, {} as never);

describe('batches sent by the terminal gateway', () => {
  beforeEach(() => {
    vi.mocked(importTerminalBatch)
      .mockReset()
      .mockResolvedValue(imported as never);
  });

  it.each([undefined, 'wrong', 'dev-hr-token'])('refuses the token %s', async (token) => {
    await expect(service().receiveBatch(token, batch)).rejects.toThrow(ForbiddenException);
    await expect(service().receiveBatchFile(token, file)).rejects.toThrow(ForbiddenException);
    expect(importTerminalBatch).not.toHaveBeenCalled();
  });

  it('imports under its own name and keeps to itself why somebody was away', async () => {
    const results = [
      await service().receiveBatch('dev-terminal-token', batch),
      await service().receiveBatchFile('dev-terminal-token', file),
    ];
    for (const result of results) {
      expect(result).toMatchObject({ created: 1, conflictFlags: imported.conflictFlags });
      expect(JSON.stringify(result)).not.toContain('SICK');
    }
    for (const [, importer] of vi.mocked(importTerminalBatch).mock.calls) {
      expect(importer).toEqual({ id: 'system:terminal-gateway' });
    }
  });

  it('still tells HR about absences', async () => {
    const hr = { id: 'hr-1', role: 'HR' as const };
    await expect(service().importBatch(hr, batch)).resolves.toEqual(imported);
  });
});
