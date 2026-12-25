/** Names the browser tab, the history entry and the page for screen readers. */
export function PageTitle({ children }: { children: string }) {
  return <title>{`${children} | cueq`}</title>;
}
