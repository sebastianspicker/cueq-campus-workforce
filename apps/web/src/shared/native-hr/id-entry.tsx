'use client';

import { useEffect, useState, type KeyboardEvent } from 'react';
import { FormField } from '../../components/FormField';

/** A typed ID is handed on when the field is left or on Enter, never with its first character. */
export function idInput(
  draft: string,
  setDraft: (draft: string) => void,
  value: string,
  handOn: (id: string) => void,
) {
  const commit = () => {
    if (draft.trim() !== value) handOn(draft.trim());
  };
  return {
    value: draft,
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
    onBlur: commit,
    onKeyDown: (event: Pick<KeyboardEvent, 'key' | 'preventDefault'>) => {
      if (event.key !== 'Enter') return;
      // The ID is not yet the form's; submitting now would send the form without it.
      event.preventDefault();
      commit();
    },
  };
}

export function IdEntry({
  label,
  value,
  onCommit,
  required = false,
  error = null,
  hint,
}: {
  label: string;
  value: string;
  onCommit: (id: string) => void;
  required?: boolean;
  error?: string | null;
  hint?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <FormField label={label} required={required} error={error} hint={hint}>
      <input required={required} {...idInput(draft, setDraft, value, onCommit)} />
    </FormField>
  );
}
