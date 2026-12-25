import { describe, expect, it } from 'vitest';
import { PolicyQueryService } from './policy-query.service.js';

describe('the rules in force on a date', () => {
  it('says from when rules exist instead of answering with an empty list alone', async () => {
    const service = new PolicyQueryService();

    await expect(service.policyBundle({ asOf: '2023-12-31' })).resolves.toEqual({
      asOf: '2023-12-31',
      policies: [],
      notice: 'There are no rules before 2024-01-01.',
    });
    expect(await service.policyBundle({ asOf: '2024-01-01' })).not.toHaveProperty('notice');
  });
});
