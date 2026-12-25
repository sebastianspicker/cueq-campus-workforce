import { createElement } from 'react';
import { useTranslations } from 'next-intl';
import { expect, it } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { AuditFilterForm, tooLong } from './audit-filter-form';
import { AuditTable } from './audit-table';

const id = (n: number) => `c${String(n).padStart(24, '0')}`;
const filter = {
  from: '2026-03-01',
  to: '2026-03-31',
  action: '',
  entityType: 'Booking',
  actorId: id(1),
  actorName: 'Ada Lovelace',
  entityId: id(2),
};

function Screen() {
  const t = useTranslations('pages.audit');
  return createElement(
    'div',
    null,
    createElement(AuditFilterForm, { t, filter, loading: false, onSubmit: () => {} }),
    createElement(AuditTable, {
      t,
      onFilter: () => {},
      items: [
        {
          id: id(3),
          timestamp: '2026-03-09T09:00:00.000Z',
          actorId: id(1),
          actorName: 'Ada Lovelace',
          automatic: false,
          action: 'TIME_TYPE_UPDATED',
          entityType: 'TimeType',
          entityId: id(4),
          reason: null,
          changedFields: ['delegateId', 'escalationRoles', 'from'],
          values: {
            before: { delegateId: id(5), from: '2026-01-01T00:00:00.000Z' },
            after: { delegateId: [id(6)], escalationRoles: ['TEAM_LEAD', 'HR'], from: null },
          },
        },
      ],
    }),
  );
}

it('names actions and objects and shows no id, with or without the person directory', () => {
  for (const capabilities of [[], ['personnel.read' as const]]) {
    const markup = renderScreen(createElement(Screen), { role: 'HR', capabilities });
    expectReadable(markup);
    expect(markup).toContain('Zeitart geändert');
    expect(markup).toContain('Nur ein Eintrag: Buchung');
    expect(markup).toContain('Ada Lovelace');
    expect(markup).toContain('Teamleitung, Personalstelle');
    expect(markup).not.toContain('>TIME_TYPE_UPDATED<');
  }
});

it('knows which periods the API refuses', () => {
  expect(tooLong('2027-01-01', '2027-12-31')).toBe(false);
  expect(tooLong('2028-01-01', '2028-12-31')).toBe(false);
  expect(tooLong('2027-01-01', '2028-01-02')).toBe(true);
  expect(tooLong('2027-01-01', '2028-01-01')).toBe(false);
});
