import { createElement } from 'react';
import { expect, it } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { CheckFailed } from './period-detail';

it('offers to load a failed check again', () => {
  const markup = renderScreen(
    createElement(CheckFailed, { error: 'Fehler beim Prüfen', onReload: () => {} }),
    { role: 'HR' },
  );
  expectReadable(markup);
  expect(markup).toContain('Fehler beim Prüfen');
  expect(markup).toContain('>Neu laden</button>');
});
