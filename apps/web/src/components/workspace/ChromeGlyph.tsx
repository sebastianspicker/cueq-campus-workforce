import type { ReactNode } from 'react';

type ChromeGlyphName = 'search' | 'menu' | 'close';

const GLYPHS: Record<ChromeGlyphName, ReactNode> = {
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
};

export function ChromeGlyph({ name }: { name: ChromeGlyphName }) {
  return (
    <svg className="cq-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {GLYPHS[name]}
    </svg>
  );
}
