import type { ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

// The handler is read off the element tree, so the hooks only need to stand still.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useEffect: () => {},
  useId: () => 'id',
  useRef: () => ({ current: null }),
  useState: (value: unknown) => [value, () => {}],
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

it('keeps its submit event from a form around it', () => {
  const onConfirm = vi.fn();
  const dialog = ConfirmDialog({
    title: 'Sure?',
    children: null,
    confirmLabel: 'Do it',
    onConfirm,
    onClose: () => {},
  }) as ReactElement<{ children: ReactElement<{ onSubmit: (event: object) => void }> }>;
  const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };

  dialog.props.children.props.onSubmit(event);

  expect(event.stopPropagation).toHaveBeenCalled();
  expect(onConfirm).toHaveBeenCalled();
});
