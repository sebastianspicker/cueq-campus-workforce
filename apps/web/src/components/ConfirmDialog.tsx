'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from './FormField';

interface ConfirmDialogProps {
  /** Says what happens, as a question or a heading: "Zeitraum wieder öffnen?" */
  title: string;
  /** What changes and what is lost. */
  children: ReactNode;
  /** The action itself: "Wieder öffnen", never "OK". */
  confirmLabel: string;
  danger?: boolean;
  /** Set while something the action needs is still to be chosen. */
  confirmDisabled?: boolean;
  /** Asks for a reason and passes it on. */
  reason?: { label: string; minLength: number; hint?: string };
  onConfirm: (reason: string) => unknown;
  onClose: () => void;
}

/**
 * Asks before an action that other people notice or that cannot be undone. Render it only while it
 * is needed; the browser keeps the focus inside and gives it back to the button that opened it.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger = false,
  confirmDisabled = false,
  reason,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const t = useTranslations('app');
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    // A dialog placed inside a form must not submit that form as well.
    event.stopPropagation();
    onClose();
    void onConfirm(text.trim());
  }

  return (
    <dialog
      ref={dialog}
      className="cq-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <form onSubmit={submit}>
        <h2 id={titleId}>{title}</h2>
        {children}
        {reason ? (
          <FormField label={reason.label} hint={reason.hint} required>
            <textarea
              required
              rows={3}
              minLength={reason.minLength}
              maxLength={1000}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </FormField>
        ) : null}
        <div className="cq-inline-actions">
          <button
            type="submit"
            className={danger ? 'cq-btn-danger' : undefined}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </button>
          <button type="button" className="cq-btn-secondary" onClick={onClose}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
