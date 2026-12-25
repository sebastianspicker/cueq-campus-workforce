'use client';

import { SectionCard } from '../../components/SectionCard';
import { PersonPicker } from './person-picker';

/** Whose records a screen shows; without a choice it shows one's own. */
export function PersonFilter({
  label,
  ownHint,
  person,
  onChange,
}: {
  label: string;
  ownHint: string;
  person: { id: string; name: string };
  onChange: (person: { id: string; name: string }) => void;
}) {
  return (
    <SectionCard>
      <PersonPicker
        label={label}
        value={person.id}
        valueName={person.name}
        onChange={(id, name) => onChange({ id, name })}
      />
      {person.id ? null : <p>{ownHint}</p>}
    </SectionCard>
  );
}
