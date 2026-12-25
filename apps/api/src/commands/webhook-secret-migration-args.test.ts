import { describe, expect, it } from 'vitest';
import { parseWebhookSecretMigrationMode } from './webhook-secret-migration-args.js';

describe('webhook secret migration arguments', () => {
  it.each([[[]], [['--dry-run']], [['--', '--dry-run']]])('reads %j as a dry run', (args) => {
    expect(parseWebhookSecretMigrationMode(args)).toEqual({ dryRun: true });
  });

  it('applies only with both confirmations', () => {
    expect(parseWebhookSecretMigrationMode(['--apply', '--maintenance-window-confirmed'])).toEqual({
      dryRun: false,
    });
  });

  it.each([
    [['--apply']],
    [['--maintenance-window-confirmed']],
    [['--maintenance-window-confirmed', '--apply']],
    [['--apply', '--maintenance-window-confirmed', '--dry-run']],
  ])('refuses %j', (args) => {
    expect(() => parseWebhookSecretMigrationMode(args)).toThrow(/Unsupported/u);
  });
});
