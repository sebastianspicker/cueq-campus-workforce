import { describe, expect, it, vi } from 'vitest';
import { DocumentQueryService } from './document-query.service.js';

describe('documents whose retention period is over', () => {
  it('leaves out the withdrawn ones, which nothing is left to do about', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);
    const service = new DocumentQueryService({ $queryRaw } as never, {} as never);
    await service.retentionDue('c00000000000000000000001', {});
    const sql = $queryRaw.mock.calls[0]![0].sql.replace(/\s+/g, ' ');
    expect(sql).toContain('d."retainUntil" < ? AND d."withdrawnAt" IS NULL');
  });
});
