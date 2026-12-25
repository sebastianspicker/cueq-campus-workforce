'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/** Heading of a detail opened from a list; takes the focus so that the opening is noticed. */
export function DetailHeading({
  children,
  focus = true,
  as: Heading = 'h3',
}: {
  children: ReactNode;
  focus?: boolean;
  /** `h2` when the detail is not inside a section that already has a heading. */
  as?: 'h2' | 'h3';
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <Heading ref={heading} tabIndex={-1} className="cq-detail-title">
      {children}
    </Heading>
  );
}
