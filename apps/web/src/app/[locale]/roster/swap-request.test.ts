import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { expectReadable, renderScreen } from '../../../shared/native-hr/screen-test';
import { SwapRequest } from './swap-request';

vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeResource: () => ({ phase: 'error', data: null, error: null, load: async () => {} }),
  useNativeMutation: () => ({ loading: false, error: null, refused: new Set() }),
}));

it('says that the colleagues could not be loaded, not that there are none', () => {
  const markup = renderScreen(
    createElement(SwapRequest, {
      shift: {
        shiftId: 's',
        rosterId: 'r',
        assignmentId: 'a',
        organizationUnitId: 'u',
        organizationUnitName: 'Bibliothek',
        startTime: '2099-03-02T05:00:00.000Z',
        endTime: '2099-03-02T13:00:00.000Z',
        shiftType: 'EARLY',
      },
      personId: 'me',
      onClose: () => {},
      onDone: () => {},
    }),
  );
  expectReadable(markup);
  expect(markup).toContain('Neu laden');
  expect(markup).not.toContain('niemand');
});
