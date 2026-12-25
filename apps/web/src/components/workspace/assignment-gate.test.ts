import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectReadable, renderScreen } from '../../shared/testing/render-screen';
import de from '../../messages/de.json';
import { AssignmentGate } from './AssignmentGate';
import { needsAssignment } from './assignment-selection';
import type { AssignmentContextState } from './use-assignment-context';

const appointment = (id: string, label: string) => ({ id, label, legacy: false, active: true });

function gate(state: Partial<AssignmentContextState>) {
  const context: AssignmentContextState = {
    items: [],
    selectedId: null,
    nextCursor: null,
    phase: 'ready',
    select: vi.fn(),
    retry: vi.fn(),
    loadMore: vi.fn(),
    ...state,
  };
  return renderScreen(createElement(AssignmentGate, { context, messages: de.app as never }));
}

describe('the page before an appointment is known', () => {
  it('offers several appointments by name', () => {
    const markup = gate({
      items: [
        appointment('c00000000000000000000001', 'Bibliothek'),
        appointment('c00000000000000000000002', 'Rechenzentrum'),
      ],
    });
    expect(markup).toContain('<select');
    expect(markup).toContain('Bibliothek');
    expect(markup).toContain('Rechenzentrum');
    expectReadable(markup);
  });

  it('says that there is none', () => {
    const markup = gate({});
    expect(markup).toContain('Für Sie ist keine Beschäftigung hinterlegt.');
    expect(markup).not.toContain('<select');
  });

  it('shows a failed request with a way to try again', () => {
    const markup = gate({ phase: 'error' });
    expect(markup).toContain('konnten nicht geladen werden');
    expect(markup).toContain('Neu laden</button>');
  });

  it('waits while loading', () => {
    expect(gate({ phase: 'loading' })).toContain(de.app.assignmentLoading);
  });

  it('stands only before pages that are about one appointment', () => {
    for (const page of ['dashboard', 'bookings', 'leave', 'team-calendar', 'approvals'])
      expect(needsAssignment(`/de/${page}`, 'de', 'HR')).toBe(true);
    for (const page of ['settings', 'inbox', 'documents', 'employment', 'closing', 'roster'])
      expect(needsAssignment(`/de/${page}`, 'de', 'HR')).toBe(false);
    expect(needsAssignment('/en/roster', 'en', 'EMPLOYEE')).toBe(true);
    expect(needsAssignment('/en/oncall', 'en', 'TEAM_LEAD')).toBe(false);
    expect(needsAssignment('/de', 'de', 'EMPLOYEE')).toBe(false);
  });
});
