import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DocumentCreate } from './document-create';

const created = { id: 'c00000000000000000000811' };
const draft = {
  personId: 'c00000000000000000000812',
  personName: 'Ada Lovelace',
  assignmentId: 'c00000000000000000000813',
  title: 'Arbeitsvertrag',
  expires: '',
  retain: '',
};

// The form alone, without a renderer, already filled in and with a server that accepts it.
vi.mock('react', async (original) => ({
  ...(await original<object>()),
  useState: (initial: unknown) => [typeof initial === 'object' ? draft : initial, vi.fn()],
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('../../../shared/native-hr/use-native-resource', () => ({
  useNativeMutation: () => ({ loading: false, save: async () => created }),
}));

function formOf(node: ReactNode): ReactElement<{ onSubmit: (event: unknown) => void }> | null {
  if (Array.isArray(node)) return node.map(formOf).find(Boolean) ?? null;
  const element = node as ReactElement<{ children?: ReactNode; onSubmit: () => void }> | null;
  if (!element?.props) return null;
  return element.type === 'form' ? element : formOf(element.props.children);
}

describe('a new document', () => {
  it('is opened once it exists, so that the file can be uploaded', async () => {
    const onCreated = vi.fn();
    formOf(DocumentCreate({ after: async () => {}, onCreated }))!.props.onSubmit({
      preventDefault: () => {},
    });
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalledWith(created.id));
  });
});
