import { describe, expect, it } from 'vitest';
import { toAuditEntryItem } from './audit-entry.mapper.js';

const entry = {
  id: 'entry',
  timestamp: new Date('2026-03-01T10:00:00.000Z'),
  actorId: 'person',
  action: 'UPDATED',
  entityId: 'object',
  reason: null,
  automatic: false,
};

describe('audit entries for readers', () => {
  it('shows old and new values of a configuration change and names the actor', () => {
    const item = toAuditEntryItem(
      {
        ...entry,
        entityType: 'TimeThresholdPolicy',
        before: { dailyMaxMinutes: 600, minRestMinutes: 660 },
        after: { dailyMaxMinutes: 720, minRestMinutes: 660 },
      },
      new Map([['person', 'Ada Admin']]),
    );
    expect(item).toMatchObject({
      actorName: 'Ada Admin',
      changedFields: ['dailyMaxMinutes'],
      values: { before: { dailyMaxMinutes: 600 }, after: { dailyMaxMinutes: 720 } },
    });
  });

  const limits = { id: 'old', dailyMaxMinutes: 600, minRestMinutes: 660, activeTo: null };
  const rule = { id: 'old', escalationDeadlineHours: 48, maxDelegationDepth: 3 };

  it.each([
    ['TimeThresholdPolicy', [limits], { ...limits, id: 'new', dailyMaxMinutes: 720 }],
    ['TimeThresholdPolicy', { '0': limits }, { ...limits, id: 'new', dailyMaxMinutes: 720 }],
    ['WorkflowPolicy', [rule], { ...rule, id: 'new', escalationDeadlineHours: 24 }],
  ])('reads the replaced %s out of the list the API writes', (entityType, before, after) => {
    const item = toAuditEntryItem({ ...entry, entityType, before, after }, new Map());
    expect(item.changedFields).toHaveLength(1);
    expect(item.values?.before).toMatchObject({ id: 'old' });
  });

  it('has nothing to compare when nothing was replaced', () => {
    const item = toAuditEntryItem(
      { ...entry, entityType: 'TimeThresholdPolicy', before: [], after: { dailyMaxMinutes: 720 } },
      new Map(),
    );
    expect(item.values?.before).toBeNull();
  });

  it.each(['Absence', 'Person', 'ProfileChangeRequest', 'SomethingNew'])(
    'names the changed fields of %s but never a value',
    (entityType) => {
      const item = toAuditEntryItem(
        { ...entry, entityType, before: null, after: { type: 'SICK', days: 3 } },
        new Map(),
      );
      expect(item).toMatchObject({
        actorName: null,
        changedFields: ['days', 'type'],
        values: null,
      });
      expect(JSON.stringify(item)).not.toContain('SICK');
    },
  );
});
