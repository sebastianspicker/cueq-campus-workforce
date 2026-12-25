'use client';

import { useEffect, useRef } from 'react';

/** Accessible success and error feedback surface for asynchronous workspace actions. */
interface StatusBannerProps {
  message?: string | null;
  error?: string | null;
}

/**
 * Announces non-error feedback and errors through their respective live roles. If the button of the
 * action is gone or was disabled meanwhile, the focus is lost; it then continues from the result.
 */
export function StatusBanner({ message, error }: StatusBannerProps) {
  const banner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if ((message || error) && document.activeElement === document.body) {
      banner.current?.focus({ preventScroll: true });
    }
  }, [message, error]);

  return (
    <div ref={banner} className="cq-status-stack" tabIndex={-1}>
      <div role="status">{message ? <p className="cq-status-ok">{message}</p> : null}</div>
      <div role="alert">{error ? <p className="cq-status-error">{error}</p> : null}</div>
    </div>
  );
}
