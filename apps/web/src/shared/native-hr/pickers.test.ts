import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collection } from '../testing/render-screen';
import { expectReadable, OWN_ID, renderScreen } from './screen-test';
import { idInput } from './id-entry';
import { OrganizationPicker } from './organization-picker';
import { PersonPicker } from './person-picker';
import DocumentsPage from '../../app/[locale]/documents/page';
import EmploymentPage from '../../app/[locale]/employment/page';

const directory = vi.hoisted(() => ({ items: [] as Array<Record<string, string>> }));

vi.mock('./use-native-resource', async (original) => ({
  ...(await original<object>()),
  useNativeCollection: (path: string) =>
    collection(
      path.startsWith('/v1/personnel?')
        ? directory.items
        : path.startsWith('/v1/personnel/organizations')
          ? [{ id: 'c00000000000000000000009', name: 'Bibliothek' }]
          : [],
    ),
}));

const person = (id: string) => ({ id, firstName: 'Ada', lastName: 'Byron' });
const HIDDEN = 'c00000000000000000000007';
const picker = (value = '') =>
  renderScreen(createElement(PersonPicker, { label: 'Vertretung', value, onChange: () => {} }));

describe('choosing a person', () => {
  beforeEach(() => {
    directory.items = [];
  });

  it.each([[[]], [[person(OWN_ID)]]])('offers the ID as a second way', (items) => {
    directory.items = items;
    const markup = picker();
    expect(markup).toContain('type="search"');
    expect(markup).toContain('Vertretung: ID eingeben');
  });

  it('asks for a name only when the directory shows others', () => {
    directory.items = [person(OWN_ID), person(HIDDEN)];
    expect(picker()).not.toContain('ID eingeben');
  });

  it('says that the name is not visible instead of showing a bare ID', () => {
    expect(picker(HIDDEN)).toContain(`Name nicht sichtbar (ID ${HIDDEN})`);
  });

  it('hands a typed ID on when the field is left or on Enter', () => {
    const handOn = vi.fn();
    const setDraft = vi.fn();
    idInput('', setDraft, '', handOn).onChange({ target: { value: 'c' } });
    expect(setDraft).toHaveBeenCalledWith('c');
    expect(handOn).not.toHaveBeenCalled();

    idInput(' abc ', setDraft, '', handOn).onBlur();
    expect(handOn).toHaveBeenLastCalledWith('abc');

    const preventDefault = vi.fn();
    idInput('def', setDraft, '', handOn).onKeyDown({ key: 'Enter', preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(handOn).toHaveBeenLastCalledWith('def');
  });
});

describe('choosing a unit', () => {
  const units = (value: string, idEntry: boolean) =>
    renderScreen(createElement(OrganizationPicker, { value, idEntry, onChange: () => {} }));

  it('names a unit that cannot be read as such', () => {
    expect(units(HIDDEN, false)).toContain(`Name nicht sichtbar (ID ${HIDDEN})`);
  });

  it('takes a typed ID where the screen asks for it', () => {
    expect(units('', true)).toContain('Organisationseinheit: ID eingeben');
    expect(units('', false)).not.toContain('ID eingeben');
  });
});

describe('the person filter', () => {
  const pages = { Dokumente: DocumentsPage, Beschäftigung: EmploymentPage };

  it.each(Object.entries(pages))('%s: follows the directory, not the role', (label, Page) => {
    directory.items = [person(OWN_ID)];
    expect(renderScreen(createElement(Page))).not.toContain(`${label} von`);

    directory.items = [person(OWN_ID), person(HIDDEN)];
    const markup = renderScreen(createElement(Page), { role: 'EMPLOYEE' });
    expect(markup).toContain(`${label} von`);
    expectReadable(markup);
  });
});
