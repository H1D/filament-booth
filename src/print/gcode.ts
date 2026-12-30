/**
 * G-code text to extrusion runs, plus the slicer's own header comments.
 * Millimetres and plate coordinates throughout.
 */
import { BOUNDS } from "../document";
import { ARC_TOL, DEFAULT_WIDTH, FILAMENT_DIAMETER, H0 } from "./calibration";

/** One continuous extrusion: points, widths (mm) and feed (mm/s) run in parallel. */
export interface Run {
  tool?: number;
  feat: string | null;
  layer: number; // 0-based counter of layer changes
  z: number;
  pts: number[]; // flat x, y
  w: number[];
  v: number[];
}

export interface Toolpath {
  runs: Run[];
  /** Seconds per layer counter, and part-fan duty 0..1. */
  layerTime: Float64Array;
  layerFan: Float64Array;
  /** The slicer wrote `; LINE_WIDTH:` tags. Without them widths come from E. */
  widthTagged: boolean;
  /** Feature names came from Cura or PrusaSlicer, which tag outer and inner walls apart but not every bottom skin. */
  otherSlicer: boolean;
}

function arcPoints(out: number[], x0: number, y0: number, x1: number, y1: number, i: number, j: number, cw: boolean): void {
  const cx = x0 + i, cy = y0 + j, r = Math.hypot(i, j), a0 = Math.atan2(y0 - cy, x0 - cx);
  const a1 = Math.atan2(y1 - cy, x1 - cx), TAU = 2 * Math.PI;
  let sweep = (((cw ? a0 - a1 : a1 - a0) % TAU) + TAU) % TAU;
  if (sweep < 1e-9) sweep = TAU;
  const step = r > ARC_TOL ? 2 * Math.acos(Math.max(-1, 1 - ARC_TOL / r)) : Math.PI / 2;
  const n = Math.max(1, Math.ceil(sweep / step));
  for (let k = 1; k < n; k++) {
    const a = a0 + (cw ? -1 : 1) * sweep * k / n;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  out.push(x1, y1);
}

/** Seconds for a move of `len` mm at feed `v` mm/s: short moves only reach sqrt(acc * len). */
const moveTime = (len: number, v: number, acc: number): number => (len > 0 && v > 0 ? len / Math.min(v, Math.sqrt(acc * len)) : 0);

function argOf(line: string, key: string, fallback = NaN): number {
  for (const t of line.split(";")[0].split(" ").slice(1)) if (t[0] === key) return parseFloat(t.slice(1));
  return fallback;
}

interface Words { X: number; Y: number; Z: number; E: number; I: number; J: number; F: number }

function setWord(w: Words, letter: string, value: number): boolean {
  switch (letter) {
    case "X": w.X = value; return true;
    case "Y": w.Y = value; return true;
    case "Z": w.Z = value; return true;
    case "E": w.E = value; return true;
    case "I": w.I = value; return true;
    case "J": w.J = value; return true;
    case "F": w.F = value; return true;
    default: return false;
  }
}

/**
 * Other slicers' feature names in Bambu / Orca's words. PrusaSlicer and
 * SuperSlicer tag bottom skins as plain solid infill, Cura tags every skin
 * SKIN: both are told apart by what lies above (exposed.ts).
 */
const FEATURE_NAMES: ReadonlyMap<string, string> = new Map([
  // PrusaSlicer, SuperSlicer, Slic3r
  ["External perimeter", "Outer wall"], ["Perimeter", "Inner wall"], ["Overhang perimeter", "Overhang wall"],
  ["Thin wall", "Outer wall"], ["Internal infill", "Sparse infill"], ["Top solid infill", "Top surface"],
  ["Bridge infill", "Bridge"], ["Internal bridge infill", "Internal bridge"], ["Gap fill", "Gap infill"],
  ["Skirt/Brim", "Skirt"], ["Support material", "Support"], ["Support material interface", "Support interface"],
  ["Wipe tower", "Prime tower"],
  // Cura, ideaMaker
  ["WALL-OUTER", "Outer wall"], ["WALL-INNER", "Inner wall"], ["SKIN", "Solid infill"], ["FILL", "Sparse infill"],
  ["SUPPORT", "Support"], ["SUPPORT-INFILL", "Support"], ["SUPPORT-INTERFACE", "Support interface"],
  ["SKIRT", "Skirt"], ["PRIME-TOWER", "Prime tower"],
]);


/** Layer markers: Bambu / Orca, PrusaSlicer / Orca, Cura. A file may write more than one kind, so the first kind seen counts. */
const LAYER_MARKS = ["; CHANGE_LAYER", "; LAYER ", ";LAYER_CHANGE", ";LAYER:"] as const;

/** Seconds in "1d 5h 58m 42s". */
function seconds(s: string): number {
  const hms: Record<string, number> = {};
  for (const [, n, u] of s.matchAll(/(\d+)\s*([dhms])/g)) hms[u] = +n;
  return (hms.d || 0) * 86400 + (hms.h || 0) * 3600 + (hms.m || 0) * 60 + (hms.s || 0);
}

/**
 * Reads Bambu Studio, OrcaSlicer, PrusaSlicer and Cura G-code, in relative or
 * absolute extrusion (M83 / M82). Without width tags (`; LINE_WIDTH:`,
 * `;WIDTH:`) the width comes from E: Slic3r's bead area
 * (w - H) H + pi H^2 / 4, on 1.75 mm filament.
 */
export function parse(text: string, H: number = H0): Toolpath {
  const runs: Run[] = [], lt: number[] = [], lf: number[] = [];
  let tool = 0, flushing = false;
  let cur: Run | null = null, x = 0, y = 0, z = 0, absolute = true, feat: string | null = null, w = DEFAULT_WIDTH, layer = -1, pos = 0;
  let feed = 50, acc = 6000, fan = 0, total = 0, widthFromE = true, layerMark = -1, absoluteE = false, lastE = 0, otherSlicer = false;
  const featureOf = (tag: string): string => {
    const name = FEATURE_NAMES.get(tag);
    if (name === undefined) return tag;
    otherSlicer = true;
    return name;
  };
  const spend = (t: number): void => {
    if (layer >= 0 && t > 0) { lt[layer] = (lt[layer] || 0) + t; lf[layer] = (lf[layer] || 0) + t * fan; }
  };
  const p: Words = { X: NaN, Y: NaN, Z: NaN, E: NaN, I: 0, J: 0, F: NaN };
  const arcBuf: number[] = [];
  const filamentArea = Math.PI * (FILAMENT_DIAMETER / 2) ** 2;
  while (pos < text.length) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = text.length;
    const c0 = text.charCodeAt(pos);
    if (c0 === 59) { // ;
      const mark = LAYER_MARKS.findIndex((m) => text.startsWith(m, pos));
      if (text.startsWith("; FLUSH_START", pos)) { flushing = true; cur = null; }
      else if (text.startsWith("; FLUSH_END", pos)) flushing = false;
      else if (text.startsWith("; FEATURE:", pos)) { feat = featureOf(text.slice(pos + 10, eol).trim()); cur = null; }
      else if (text.startsWith(";TYPE:", pos)) { feat = featureOf(text.slice(pos + 6, eol).trim()); cur = null; }
      else if (text.startsWith("; LINE_WIDTH:", pos)) { w = parseFloat(text.slice(pos + 13, eol)); widthFromE = false; }
      else if (text.startsWith(";WIDTH:", pos)) { w = parseFloat(text.slice(pos + 7, eol)); widthFromE = false; }
      else if (mark >= 0) {
        if (layerMark < 0) layerMark = mark;
        if (mark === layerMark) { layer++; cur = null; }
      } else if (text.startsWith("; model printing time:", pos)) total = seconds(text.slice(pos, eol).split(";")[1]); // Bambu / Orca, e.g. 5h 58m 42s
      else if (text.startsWith(";TIME:", pos) && !total) total = parseFloat(text.slice(pos + 6, eol)) || 0; // Cura, in seconds
      else if (text.startsWith("; estimated printing time (normal mode) =", pos)) total = seconds(text.slice(pos + 41, eol)); // PrusaSlicer
    } else if (c0 === 84 || c0 === 32 || c0 === 9) {
      // The A1's start script indents Tn. T255 (unload) and T1000 (AMS check) aren't slots.
      const selected = /^\s*T(\d+)(?=\s|;|$)/.exec(text.slice(pos, eol));
      if (selected && +selected[1] <= BOUNDS.tool.max && +selected[1] !== tool) { tool = +selected[1]; cur = null; }
    } else if (c0 === 77) { // M
      const line = text.slice(pos, eol);
      if (line.startsWith("M82") && !/\d/.test(line[3] ?? "")) absoluteE = true;
      else if (line.startsWith("M83") && !/\d/.test(line[3] ?? "")) absoluteE = false;
      else if (line.startsWith("M106 ") && argOf(line, "P", 1) === 1) fan = argOf(line, "S", 0) / 255; // P1 / no P: part fan
      else if (line.startsWith("M107") && argOf(line, "P", 1) === 1) fan = 0;
      else if (line.startsWith("M204 ") && argOf(line, "S")) acc = argOf(line, "S");
    } else if (c0 === 71) { // G
      const g = text.slice(pos, pos + 3);
      if (g === "G90") absolute = true;
      else if (g === "G91") absolute = false;
      else if (g === "G92") { const e = argOf(text.slice(pos, eol), "E"); if (!Number.isNaN(e)) lastE = e; }
      else if (g === "G4 ") { const line = text.slice(pos, eol); spend(argOf(line, "P", 0) / 1000 + argOf(line, "S", 0)); }
      else if (g === "G0 " || g === "G1 " || g === "G2 " || g === "G3 ") {
        let semi = text.indexOf(";", pos);
        if (semi < 0 || semi > eol) semi = eol;
        p.X = p.Y = p.Z = p.F = p.E = NaN; p.I = p.J = 0;
        let hasIJ = false;
        for (const t of text.slice(pos + 3, semi).split(" ")) {
          if (t && setWord(p, t[0], parseFloat(t.slice(1)))) hasIJ ||= t[0] === "I" || t[0] === "J";
        }
        if (!Number.isNaN(p.F)) feed = p.F / 60;
        let e = 0; // filament fed by this move (mm)
        if (!Number.isNaN(p.E)) { e = absoluteE ? p.E - lastE : p.E; lastE = absoluteE ? p.E : lastE + p.E; }
        const nx = absolute ? (Number.isNaN(p.X) ? x : p.X) : x + (Number.isNaN(p.X) ? 0 : p.X);
        const ny = absolute ? (Number.isNaN(p.Y) ? y : p.Y) : y + (Number.isNaN(p.Y) ? 0 : p.Y);
        const nz = absolute ? (Number.isNaN(p.Z) ? z : p.Z) : z + (Number.isNaN(p.Z) ? 0 : p.Z);
        const arc = (g === "G2 " || g === "G3 ") && hasIJ; // full circles end where they start
        const moved = Math.abs(nx - x) > 1e-6 || Math.abs(ny - y) > 1e-6 || arc;
        let len: number;
        if (arc) {
          arcBuf.length = 0;
          arcPoints(arcBuf, x, y, nx, ny, p.I, p.J, g === "G2 ");
          len = 0;
          for (let k = 0, px = x, py = y; k < arcBuf.length; k += 2) { len += Math.hypot(arcBuf[k] - px, arcBuf[k + 1] - py); px = arcBuf[k]; py = arcBuf[k + 1]; }
        } else len = Math.hypot(nx - x, ny - y);
        spend(moveTime(Math.hypot(len, nz - z) || Math.abs(e), feed, acc));
        if (!flushing && e > 0 && moved && Math.abs(nz - z) < 1e-6) {
          if (widthFromE && len > 0) w = e * filamentArea / (len * H) + H * (1 - Math.PI / 4);
          if (!cur) { cur = { tool, feat, layer, z, pts: [x, y], w: [w], v: [feed] }; runs.push(cur); }
          const before = cur.pts.length;
          if (arc) cur.pts.push(...arcBuf);
          else cur.pts.push(nx, ny);
          for (let k = before; k < cur.pts.length; k += 2) { cur.w.push(w); cur.v.push(feed); }
        } else if (moved || Math.abs(nz - z) > 1e-6) cur = null; // travel / wipe / hop; F-only or E-only lines don't end a bead
        x = nx; y = ny; z = nz;
      }
    }
    pos = eol + 1;
  }
  const n = lt.length;
  const layerTime = Float64Array.from({ length: n }, (_, k) => lt[k] || 0);
  const layerFan = Float64Array.from({ length: n }, (_, k) => (lt[k] ? lf[k] / lt[k] : 0));
  const sum = layerTime.reduce((s, t) => s + t, 0);
  if (total && sum) for (let k = 0; k < n; k++) layerTime[k] *= total / sum; // trust the slicer's total, keep our split
  return { runs, layerTime, layerFan, widthTagged: !widthFromE, otherSlicer };
}
