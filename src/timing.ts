/**
 * timing.ts: User Timing measures for the stages of a photo, named `photo:<stage>`.
 * They change nothing the photo does. tools/bench/photo.ts reads them from
 * `performance.getEntriesByType("measure")`, and DevTools shows them in its
 * Performance panel.
 */

/** Records `photo:<stage>` from `startMs` (a performance.now() reading) to now. */
export function measureStage(stage: string, startMs: number): void {
  try {
    performance.measure(`photo:${stage}`, { start: startMs, end: performance.now() });
  } catch {
    // No User Timing here (an old runtime or a test fake). Timing is never worth a photo.
  }
}
