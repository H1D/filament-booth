/** Parsed toolpath to centreline: which extrusions are visible, and the tables the print reports. */
import { BOUNDS } from "../document";
import type { Centreline } from "../print";
import { INNER_WALL_MIN_WIDTH, JITTER, KEEP, PART } from "./calibration";
import { centreline } from "./centreline";
import { coverFaces } from "./cover";
import { coverFacesParallel, coverWorkers } from "./cover-parallel";
import { exposedInner } from "./exposed";
import { parse } from "./gcode";
import type { Run, Toolpath } from "./gcode";

export interface PrintTables {
  /** Indexed by Z / H, entry 0 unused, as the .bin. A layer counter k prints at Z = H (k + 1). */
  layerTimeS: Float32Array;
  layerFan: Float32Array;
}

export function tablesOf(tp: Toolpath): PrintTables {
  const shift = (a: Float64Array): Float32Array => Float32Array.from({ length: a.length + 1 }, (_, k) => (k ? a[k - 1] : 0));
  return { layerTimeS: shift(tp.layerTime), layerFan: shift(tp.layerFan) };
}

/**
 * Keeps the walls and skins that show, then builds the centreline. A G-code
 * without width tags in Bambu / Orca's words comes from a slicer that tags every
 * wall alike: its walls are told apart by width. Its skins, and those of Cura
 * and PrusaSlicer, which tag no bottom surface, are told apart by what lies
 * above them.
 */
export function wallsToCentreline(tp: Toolpath, H: number, jitter: number = JITTER, shown: Run[] = shownRuns(tp)): Centreline & { tools: number[] } {
  const active = new Set<number>();
  for (const r of shown) active.add(r.tool ?? 0);
  const tools = [...active].sort((a, b) => a - b);
  if (tools.length > BOUNDS.paletteSize.max) throw new Error(`this print uses ${tools.length} visible filaments. Use up to ${BOUNDS.paletteSize.max} per plate`);
  const cl = centreline(shown, H, jitter, tools);
  if (!cl.n) throw new Error("no walls or skins found in this G-code (it needs the feature comments Bambu Studio, OrcaSlicer, PrusaSlicer and Cura write)");
  return { ...cl, tools };
}

/** Beads are placed a layer height apart from the plate up, so a first layer of another height cannot be placed. */
export function evenLayers(tp: Toolpath, H: number): void {
  let first = Infinity;
  for (const r of tp.runs) if (r.layer >= 0 && r.feat !== null && PART.has(r.feat)) first = Math.min(first, r.z);
  if (Number.isFinite(first) && Math.abs(first - H) > 0.005) {
    throw new Error(`only even layers are modelled (this slice: ${+H.toFixed(3)} mm, first ${+first.toFixed(3)} mm). Slice again with the first layer as high as the others`);
  }
}

/**
 * Which faces of wallsToCentreline's beads the part's own material hides (cover.ts), point for
 * point. The test runs without the wobble, on a centreline whose points are the wobbled one's,
 * index for index. Seconds on a large part, so the worker sends it after the mesh.
 */
export function coverOfToolpath(tp: Toolpath, H: number): Uint8Array {
  return coverFaces(centreline(shownRuns(tp), H, 0), tp.runs, H);
}

/**
 * coverOfToolpath on workers, a band of heights each (cover-parallel.ts). The same bits. `shown` is
 * shownRuns(tp) when the caller kept it from wallsToCentreline: it is a second's work on a large part.
 */
export function coverOfToolpathParallel(tp: Toolpath, H: number, signal?: AbortSignal, make?: Parameters<typeof coverFacesParallel>[4], shown: Run[] = shownRuns(tp)): Promise<Uint8Array> {
  return coverFacesParallel(centreline(shown, H, 0), tp.runs, H, signal, make);
}

/**
 * coverOfToolpathParallel begun only where it runs on workers, so this thread goes on meanwhile;
 * null where it would run on this thread (too few cores, or a part small enough not to pay).
 */
export function coverOfToolpathOnWorkers(tp: Toolpath, H: number, signal?: AbortSignal, shown: Run[] = shownRuns(tp)): Promise<Uint8Array> | null {
  if (coverWorkers(Infinity) === 0) return null;
  const cl = centreline(shown, H, 0);
  return coverWorkers(cl.n) === 0 ? null : coverFacesParallel(cl, tp.runs, H, signal);
}

/** The extrusions the mesh shows. Relabelling an untagged slicer's wide outer walls is idempotent, and the result depends only on the toolpath. */
export function shownRuns(tp: Toolpath): Run[] {
  const { runs } = tp, untagged = !tp.widthTagged;
  if (untagged && !tp.otherSlicer) for (const r of runs) if (r.feat === "Outer wall" && r.w[0] > INNER_WALL_MIN_WIDTH) r.feat = "Inner wall";
  return runs.filter((r) => r.feat !== null && KEEP.has(r.feat)).concat(exposedInner(runs, 0.1, untagged || tp.otherSlicer));
}

/** G-code text to centreline and tables in one step, without the worker's stages. */
export function centrelineOfGcode(text: string, H: number, jitter: number = JITTER): { centreline: Centreline; tables: PrintTables } {
  const tp = parse(text, H);
  return { centreline: wallsToCentreline(tp, H, jitter), tables: tablesOf(tp) };
}
