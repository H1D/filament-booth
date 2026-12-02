/**
 * After a click opens a section or a light near the foot of the rail, scrolls
 * the rail just enough to show what opened, never so far that its header
 * leaves the top. An open that the page makes on its own does not scroll.
 */
export function revealOpened(details: HTMLDetailsElement): void {
  const rail = details.closest<HTMLElement>(".rail");
  if (rail === null) return;
  const r = details.getBoundingClientRect();
  const c = rail.getBoundingClientRect();
  const below = r.bottom - c.bottom;
  if (below <= 0) return;
  rail.scrollTop += Math.min(below, r.top - c.top);
}

/** Props for a <details> and its <summary> that reveal it when a click opens it. */
export function revealOnClick(): {
  readonly details: { onToggle: (e: { currentTarget: HTMLDetailsElement }) => void };
  readonly summary: { onClick: () => void };
} {
  let clicked = false;
  return {
    details: { onToggle: (e) => { if (clicked && e.currentTarget.open) revealOpened(e.currentTarget); clicked = false; } },
    summary: { onClick: () => { clicked = true; } },
  };
}
