import Link from 'next/link';

/** The stem of the q is the "now" line of the week plan; both share the marker color. */
export function BrandMark({ href, label }: { href: string; label: string }) {
  return (
    <Link className="cq-brand-mark" href={href} aria-label={label}>
      <svg viewBox="0 0 196 74" aria-hidden="true" focusable="false">
        <path d="M35.4 18A18 18 0 1 0 35.4 42" />
        <path d="M52 8V30A18 18 0 0 0 88 30V8" />
        <path d="M102.5 30H138A18 18 0 1 0 133 42.5" />
        <circle cx="172" cy="30" r="18" />
        <path className="cq-brand-stem" d="M190 7.5V72" />
      </svg>
    </Link>
  );
}
