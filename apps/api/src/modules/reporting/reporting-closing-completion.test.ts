import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { reportClosingCompletion } from './reporting-analytics-reports.helper.js';

describe('closing completion for a team lead without a current appointment', () => {
  it('does not fall back to the periods of all units', async () => {
    const queryRaw = vi.fn(async (_sql: TemplateStringsArray, ..._values: unknown[]) => []);
    await reportClosingCompletion(
      {
        prisma: { $queryRaw: queryRaw },
        auditHelper: { appendAudit: vi.fn() },
        personHelper: { personForUser: async () => ({ id: 'lead', organizationUnitId: '' }) },
      } as never,
      { subject: 'lead', email: 'lead@example.test', role: Role.TEAM_LEAD, claims: {} },
      { from: '2026-01-01', to: '2026-01-31' },
    );
    expect(queryRaw.mock.calls[0]?.[0].join('?')).toContain('period."organizationUnitId" =');
  });
});
