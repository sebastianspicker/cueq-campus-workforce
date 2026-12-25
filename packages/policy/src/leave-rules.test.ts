import { describe, expect, it } from 'vitest';
import { DEFAULT_LEAVE_RULE, LeaveRuleSchema } from './rules/leave-rules.js';

describe('LeaveRuleSchema', () => {
  const withDeadline = (forfeitureDeadline: string) =>
    LeaveRuleSchema.safeParse({
      ...DEFAULT_LEAVE_RULE,
      carryOver: { ...DEFAULT_LEAVE_RULE.carryOver, forfeitureDeadline },
    }).success;

  it.each(['foo', '02-30', '02-29', '13-45', '3-31', '2026-03', '2026-03-31'])(
    'rejects the carry-over deadline %s',
    (value) => expect(withDeadline(value)).toBe(false),
  );

  it.each(['03-31', '02-28', '12-31'])('accepts the carry-over deadline %s', (value) =>
    expect(withDeadline(value)).toBe(true),
  );
});
