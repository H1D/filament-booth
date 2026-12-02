/**
 * After a click opens a section or a light near the foot of the rail, scrolls
 * the rail just enough to show what opened, never so far that its header
 * leaves the top. An open that the page makes on its own does not scroll.
 */
export function revealOpened(block: HTMLElement): void {
  const rail = block.closest<HTMLElement>(".rail");
  if (rail === null) return;
  const r = block.getBoundingClientRect();
  const c = rail.getBoundingClientRect();
  const below = r.bottom - c.bottom;
  if (below <= 0) return;
  rail.scrollTop += Math.min(below, r.top - c.top);
}
