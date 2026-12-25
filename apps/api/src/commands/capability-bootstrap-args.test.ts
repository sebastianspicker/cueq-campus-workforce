import { describe, expect, it } from 'vitest';
import { parseCapabilityBootstrapArgs } from './capability-bootstrap-args.js';

const person = 'c00000000000000000000601';
const base = ['--person', person, '--capability', 'personnel.read', '--reason', 'Go-live'];

describe('first capability grant arguments', () => {
  it('only reports unless --apply is given', () => {
    expect(parseCapabilityBootstrapArgs(['--', ...base])).toEqual({
      granteeId: person,
      capabilities: ['personnel.read'],
      reason: 'Go-live',
      apply: false,
    });
    expect(parseCapabilityBootstrapArgs([...base, '--apply']).apply).toBe(true);
  });

  it.each([
    [[]],
    [base.slice(2)],
    [base.slice(0, 4)],
    [[...base, '--capability', 'everything']],
    [[...base, '--force']],
  ])('refuses %j', (args) => {
    expect(() => parseCapabilityBootstrapArgs(args)).toThrow();
  });
});
