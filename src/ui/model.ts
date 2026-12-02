/**
 * model.ts: what each rail section means, as data.
 *
 * A section is "modified" when its values differ from what a reset would
 * restore, and that reset is an Edit. Both live in this one table, so the
 * marker and the button cannot disagree about what "default" is. A look's
 * sections compare against the look the studio was copied from. The filament
 * compares against its preset. Everything else compares against the default
 * document.
 */
import {
  DEFAULT_IMPERFECTIONS, DEFAULT_SLICE, defaultDocument,
  type BoothDocument, type LookId, type StudioLight,
} from "../document";
import { applyFilamentPreset, setFocal, type Edit } from "../edits";
import { LOOK_PRESETS } from "../presets";
import type { BeadMesh, PrintSource, PrintState } from "../print";
import { defaultFStopForPart, framePart } from "../scene";

export const SECTION_IDS = ["look", "photo", "filament", "lights", "camera", "world", "props", "part", "setup", "agent"] as const;
export type SectionId = (typeof SECTION_IDS)[number];

export const SECTION_TITLES: Record<SectionId, string> = {
  look: "Look",
  photo: "Photo settings",
  filament: "Filament",
  lights: "Lights",
  camera: "Camera and lens",
  world: "Backdrop paper and environment",
  props: "Props",
  part: "Part and slicing",
  setup: "Setup",
  agent: "Agent",
};

export const DEFAULTS: Readonly<BoothDocument> = defaultDocument();

/** Deep equality for plain JSON data. */
export function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => isSame(x, b[i]));
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && isSame(Reflect.get(a, k), Reflect.get(b, k)));
}

/** "monotonic-line" to "Monotonic line". */
export function titleCase(id: string): string {
  const spaced = id.replaceAll("-", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// ---- print state ------------------------------------------------------------------

export function printSource(print: PrintState): PrintSource | null {
  switch (print.status) {
    case "empty": return null;
    case "loading": return print.source;
    case "ready": return print.loaded.source;
    case "error": return print.loaded?.source ?? null;
  }
}

export function sourceName(source: PrintSource): string {
  if (source.kind === "bin") return decodeURIComponent(source.url.split(/[?#]/)[0].split("/").pop() ?? source.url);
  return source.file.name;
}

/**
 * Slicing values can be edited only for an STL the booth slices itself. With
 * nothing open they stay editable, because they apply to the next STL.
 */
export function slicingEditable(print: PrintState): boolean {
  switch (print.status) {
    case "empty": return true;
    case "loading": return print.source.kind === "stl";
    case "ready": return print.loaded.sliced.settingsSource === "booth";
    case "error": return print.loaded === null || print.loaded.sliced.settingsSource === "booth";
  }
}

const STAGE_LABELS: Readonly<Record<string, string>> = {
  reading: "Reading the file",
  slicing: "Slicing",
  parsing: "Reading the toolpaths",
  walls: "Finding the exposed walls",
  sweeping: "Building the beads",
};

/** The pipeline's stage word as a short phrase. An unknown stage is shown as it came. */
export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? titleCase(stage);
}

// ---- looks --------------------------------------------------------------------------

export function lookStudio(base: LookId | null): BoothDocument["studio"] | null {
  return base === null ? null : LOOK_PRESETS[base].studio;
}

/** The light a look has under this id, the baseline a light's sliders reset to. */
export function lookLight(base: LookId | null, id: string, kind: StudioLight["kind"]): StudioLight | null {
  const found = lookStudio(base)?.lights.find((l) => l.id === id);
  return found !== undefined && found.kind === kind ? found : null;
}

// ---- section state ------------------------------------------------------------------

export interface SectionContext {
  readonly doc: BoothDocument;
  readonly print: PrintState;
  /** Booth.filamentModified, derived there. */
  readonly filamentModified: boolean;
}

export interface SectionState {
  readonly modified: boolean;
  /** Null when the section has nothing to reset, or here cannot be reset. */
  readonly reset: Edit | null;
}

const resetSlicing: Edit = (d) => { d.slicing = { ...DEFAULT_SLICE }; };

const resetFilament = (presetId: BoothDocument["filament"]["presetId"]): Edit => (d) => {
  applyFilamentPreset(presetId ?? DEFAULTS.filament.presetId ?? "petg-basic")(d);
  d.filament.imperfections = { ...DEFAULT_IMPERFECTIONS };
  d.filament.bed = "auto";
};

const resetLights = (base: LookId): Edit => (d) => { d.studio.lights = structuredClone(LOOK_PRESETS[base].studio.lights); };

/** The environment's own part: the paper's finish, the world light and the floor cards. The colour belongs to Look. */
const resetWorld = (base: LookId): Edit => (d) => {
  const look = LOOK_PRESETS[base].studio;
  d.studio.backdrop.roughness = look.backdrop.roughness;
  d.studio.backdrop.texture = look.backdrop.texture;
  d.studio.world = structuredClone(look.world);
  d.studio.floorCards = structuredClone(look.floorCards);
};

/** The look's backdrop colour back, and the backdrop showing again. */
const resetBackdropColour = (base: LookId): Edit => (d) => {
  d.studio.backdrop.color = [...LOOK_PRESETS[base].studio.backdrop.color];
  d.output.transparentBackground = DEFAULTS.output.transparentBackground;
};

function loadedMesh(print: PrintState): BeadMesh | null {
  if (print.status === "ready") return print.loaded.mesh;
  if (print.status === "error") return print.loaded?.mesh ?? null;
  return null;
}

/**
 * The lens, aperture, focus, pose and where the camera stands, back to how a
 * part opens: the default angles, and the part framed as on opening.
 */
const resetCamera = (defaultFStop: number, mesh: BeadMesh | null): Edit => (d) => {
  setFocal(DEFAULTS.camera.focalMm)(d);
  d.camera.fStop = defaultFStop;
  d.camera.focusPartPoint = null;
  d.camera.azimuth = DEFAULTS.camera.azimuth;
  d.camera.elevation = DEFAULTS.camera.elevation;
  if (mesh !== null) Object.assign(d.camera, framePart(mesh, d.camera, d.output.aspect));
  d.pose = { ...DEFAULTS.pose };
};

/**
 * Whether the camera stands where Frame the part puts it for this lens and frame shape, within 1 percent
 * of the distance: as far away, and looking at the same point (a pan moves that point).
 */
export function isFramed(mesh: BeadMesh, cam: BoothDocument["camera"], aspect: { w: number; h: number }): boolean {
  const frame = framePart(mesh, cam, aspect);
  const framed = frame.distance ?? cam.distance;
  const target = frame.target ?? cam.target;
  const off = Math.hypot(cam.target[0] - target[0], cam.target[1] - target[1], cam.target[2] - target[2]);
  return Math.abs(cam.distance - framed) <= framed * 0.01 && off <= framed * 0.01;
}

/**
 * Runs an edit to the lens or the frame's shape, and keeps what was automatic automatic: a camera that
 * stood framed is framed again, and an aperture at the part's default takes the new default. What was set
 * by hand stays.
 */
export function keepFramed(mesh: BeadMesh | null, run: Edit): Edit {
  return (d) => {
    if (mesh === null) { run(d); return; }
    const framed = isFramed(mesh, d.camera, d.output.aspect);
    const autoStop = d.camera.fStop === defaultFStopForPart(mesh, d.camera.focalMm, d.output.aspect);
    run(d);
    if (framed) d.camera.distance = framePart(mesh, d.camera, d.output.aspect).distance ?? d.camera.distance;
    if (autoStop) d.camera.fStop = defaultFStopForPart(mesh, d.camera.focalMm, d.output.aspect);
  };
}

/** The photo's own settings. Whether the background shows belongs to Look, so it is left as it is. */
const resetPhoto: Edit = (d) => { d.output = { ...structuredClone(DEFAULTS.output), transparentBackground: d.output.transparentBackground }; };

/** The output, less what Look owns. */
const photoPart = (output: BoothDocument["output"]) => ({ ...output, transparentBackground: false });

export function sectionState(id: SectionId, ctx: SectionContext): SectionState {
  const { doc } = ctx;
  const look = lookStudio(doc.lookBase);
  switch (id) {
    case "part": {
      const editable = slicingEditable(ctx.print);
      return { modified: editable && !isSame(doc.slicing, DEFAULT_SLICE), reset: editable ? resetSlicing : null };
    }
    case "filament": {
      const f = doc.filament;
      const modified = ctx.filamentModified || f.presetId === null
        || !isSame(f.imperfections, DEFAULT_IMPERFECTIONS) || f.bed !== "auto";
      return { modified, reset: resetFilament(f.presetId) };
    }
    case "lights":
      return doc.lookBase === null || look === null
        ? { modified: false, reset: null }
        : { modified: !isSame(doc.studio.lights, look.lights), reset: resetLights(doc.lookBase) };
    case "world":
      return doc.lookBase === null || look === null
        ? { modified: false, reset: null }
        : {
          modified: doc.studio.backdrop.roughness !== look.backdrop.roughness || doc.studio.backdrop.texture !== look.backdrop.texture
            || !isSame(doc.studio.world, look.world) || !isSame(doc.studio.floorCards, look.floorCards),
          reset: resetWorld(doc.lookBase),
        };
    case "camera": {
      const c = doc.camera;
      const d = DEFAULTS.camera;
      const mesh = loadedMesh(ctx.print);
      const defaultFStop = mesh === null ? d.fStop : defaultFStopForPart(mesh, d.focalMm, doc.output.aspect);
      return {
        modified: c.focalMm !== d.focalMm || c.fStop !== defaultFStop || c.focusPartPoint !== null || !isSame(doc.pose, DEFAULTS.pose)
          || c.azimuth !== d.azimuth || c.elevation !== d.elevation || (mesh !== null && !isFramed(mesh, c, doc.output.aspect)),
        reset: resetCamera(defaultFStop, mesh),
      };
    }
    case "look":
      // The look's own part is the backdrop colour and whether it shows; lights and the environment have their own sections.
      return doc.lookBase === null || look === null
        ? { modified: false, reset: null }
        : {
          modified: !isSame(doc.studio.backdrop.color, look.backdrop.color) || doc.output.transparentBackground !== DEFAULTS.output.transparentBackground,
          reset: resetBackdropColour(doc.lookBase),
        };
    case "photo":
      return { modified: !isSame(photoPart(doc.output), photoPart(DEFAULTS.output)), reset: keepFramed(loadedMesh(ctx.print), resetPhoto) };
    case "props":
    case "setup":
    case "agent":
      return { modified: false, reset: null };
  }
}

/**
 * A length of time in plain words: "30 seconds", "5 minutes", "1 hour". With
 * `attributive` it reads before a noun: "the 5 minute limit".
 */
export function formatDuration(seconds: number, attributive = false): string {
  const s = Math.round(seconds);
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 || attributive ? "" : "s"}`;
  if (s < 60) return unit(s, "second");
  if (s % 3600 === 0) return unit(s / 3600, "hour");
  if (s % 60 === 0) return unit(s / 60, "minute");
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

export function formatEta(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `about ${s} s left`;
  const min = Math.floor(s / 60);
  return `about ${min} min ${s % 60} s left`;
}

/** Named quality levels over the sample count. A count between them shows no level picked. */
export const QUALITY_LEVELS = [
  { value: "16", label: "Draft" }, { value: "32", label: "Standard" }, { value: "128", label: "High" }, { value: "512", label: "Best" },
] as const;

// ---- putting back -------------------------------------------------------------------

/** The parts of the document each section's Reset writes, as dotted paths. */
export const SECTION_PATHS: Readonly<Record<SectionId, readonly string[]>> = {
  look: ["studio.backdrop.color", "output.transparentBackground"],
  // The photo's Reset keeps a framed camera framed for the new shape, so its Undo puts the camera back too.
  photo: [...Object.keys(DEFAULTS.output).filter((k) => k !== "transparentBackground").map((k) => `output.${k}`), "camera.distance", "camera.fStop"],
  filament: ["filament"],
  lights: ["studio.lights"],
  camera: ["camera", "pose"],
  world: ["studio.backdrop.roughness", "studio.backdrop.texture", "studio.world", "studio.floorCards"],
  props: ["props"],
  part: ["slicing"],
  setup: [],
  agent: [],
};

/**
 * An edit that writes back what `before` held at these paths, and nothing
 * else: the Undo of a toast, which must not take back edits made since.
 */
export function restoreOf(before: Readonly<BoothDocument>, paths: readonly string[]): Edit {
  const saved = paths.map((path) => ({ path: path.split("."), value: structuredClone(path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], before)) }));
  return (d) => {
    for (const { path, value } of saved) {
      const parent = path.slice(0, -1).reduce<Record<string, unknown>>((o, k) => o[k] as Record<string, unknown>, d as unknown as Record<string, unknown>);
      parent[path[path.length - 1]!] = structuredClone(value);
    }
  };
}
