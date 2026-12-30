/**
 * document.ts: the BoothDocument: every user setting, as plain JSON.
 *
 * Invariants this file enforces by construction:
 * - One frame: Blender Z-up, metres, watts. Millimetres exist only inside
 *   print.ts (plate coordinates) and in SliceSettings, which are a slicer's
 *   native vocabulary. Branded scalars make a mm/m slip a type error.
 * - Nothing here imports three.js, a worker, or the DOM. The document is
 *   what localStorage stores and what export writes, verbatim.
 * - Presets are values, not modes: applying one copies it into the document.
 *   "Modified" is derived by comparison (booth.ts), never stored.
 *
 * Azimuth, for the camera and for every light, is one convention: degrees
 * from -Y (the side the default camera stands on, looking towards +Y) turning
 * towards +X, so +90 is +X and -90 is -X. Elevation is up from the floor
 * plane. About a point P the offset is
 *   distance * (sin az * cos el, -cos az * cos el, sin el).
 * This is render.py's camera convention and the old viewer's floor-card one.
 */
import { TOP_SURFACE_PATTERNS, type TopSurfacePattern } from "./print/orca";
import { FILAMENT_PRESETS, LOOK_PRESETS, OPTICS_PRESETS } from "./presets";
import { deg, kelvin, m, mm, watts, type Degrees, type Kelvin, type Metres, type Mm, type Rgb, type Vec3, type Watts } from "./units";

export { deg, kelvin, m, mm, watts };
export type { Degrees, Kelvin, Metres, Mm, Rgb, Vec3, Watts };

export const DOC_VERSION = 1;

export interface BoothDocument {
  version: typeof DOC_VERSION;
  /** Applies when the print source is an STL. A G-code reports its own. */
  slicing: SliceSettings;
  filament: FilamentChoice;
  studio: Studio;
  /** Which look `studio` was copied from, or null. Pure provenance. */
  lookBase: LookId | null;
  camera: CameraSetup;
  pose: Pose;
  output: OutputSetup;
  /** Objects that stand in the scene beside the part: a wall, a box, the thing the part holds. Not part of a look. */
  props: StudioProp[];
}

// ---- filament & print appearance -------------------------------------------

export const FILAMENT_PRESET_IDS = ["petg-basic", "pla-basic", "pla-matte", "pla-silk"] as const;
export type FilamentPresetId = (typeof FILAMENT_PRESET_IDS)[number];

/** The full optical recipe. The ONLY place material numbers may live;
 *  presets.ts fills these, scene.ts resolves them for both renderers. */
export interface FilamentRecipe {
  /** Linear albedo derived from the picked sRGB colour at resolve time;
   *  stored here as sRGB hex so the colour picker round-trips exactly. */
  colorHex: string;
  ior: number;
  anisotropy: number; // 0..1, Principled Anisotropic (grooves along path)
  /** Per-feature roughness: the bead shader and the Cycles graph select by
   *  the same feature code. Keys are exhaustive, no fallback branch. */
  roughness: Record<FeatureCode, number>;
  vary: number; // scales per-layer sheen + slow mottling
  /** Plate-face roughness per bed. `smooth` reuses wall roughness + gloss. */
  peiRough: number;
  peiFarRough: number;
  /** 0..1 dielectric subsurface translucency (Christensen-Burley). 0 = opaque. */
  subsurface: number;
}
export type FeatureCode = 0 | 1 | 2 | 3; // wall | top | bridge | bottom

export const OVERLAYS = ["print", "heat", "speed"] as const;
export interface Imperfections {
  heatGloss: number;   // 0..1 warm layers glossier
  softLines: number;   // 0..1 warm layers' grooves shallower (preview + Cycles normal attr)
  speedGloss: number;  // 0..1 fast walls rougher
  tauS: number;        // cooling time constant, seconds
  fanCooling: number;  // part-fan multiplier on cooling
  /** 0..1 handling smudges and fine micro-scuffs breaking up uniform gloss. */
  surfaceWear: number;
  /** 0..1 sparse matte micro-dust specks settled mostly on upward-facing surfaces. */
  dust: number;
  overlay: (typeof OVERLAYS)[number]; // debug false-colour, preview only
}
/** A well-tuned modern printer with good part cooling: faint layer-to-layer gloss
 *  shifts, a fresh part with barely any handling wear or dust. Cooling time and
 *  fan describe the physics, not the amount, so they stay at the old viewer's values. */
export const DEFAULT_IMPERFECTIONS: Imperfections = {
  heatGloss: 0.25, softLines: 0.2, speedGloss: 0.2, tauS: 10, fanCooling: 1, surfaceWear: 0.1, dust: 0.05, overlay: "print",
};

export const BED_TYPES = ["textured-pei", "smooth"] as const;
export type BedType = (typeof BED_TYPES)[number];

/** The gloss value that leaves a recipe's roughness untouched. The curve is
 *  `glossRoughness` in scene.ts. */
export const DEFAULT_GLOSS = 0.5;

export interface FilamentFinish {
  /** The preset the recipe was copied from. It stays when the recipe or gloss is
   *  edited: `Booth.filamentModified` compares them with that preset's, so
   *  editing a field back clears the mark. Null only for a document that names
   *  no preset, which the panel shows as Custom. */
  presetId: FilamentPresetId | null;
  recipe: FilamentRecipe;
  /** 0..1 UI slider, DEFAULT_GLOSS = the recipe as written. Not a blend
   *  between presets: scene.ts applies it as one monotonic curve over every
   *  roughness in `recipe`, so both renderers inherit the same gloss. */
  gloss: number;
}

export interface FilamentChoice extends FilamentFinish {
  palette: { source: string; slots: (FilamentFinish & { tool: number })[] } | null;
  imperfections: Imperfections;
  /** "auto" = trust the G-code's curr_bed_type when present (print.ts meta),
   *  else textured. An STL has no bed in file; auto means textured there. */
  bed: BedType | "auto";
}

// ---- slicing (mm: this is the slicer's boundary, parsed in print.ts) -------

export { TOP_SURFACE_PATTERNS };
export const SEAM_POSITIONS = ["aligned", "nearest", "back", "random"] as const;
export interface SliceSettings {
  layerHeight: Mm;
  outerLineWidth: Mm;
  innerLineWidth: Mm;
  wallCount: number;
  topShellLayers: number;
  topSurfacePattern: TopSurfacePattern;
  seamPosition: (typeof SEAM_POSITIONS)[number];
}
export const DEFAULT_SLICE: SliceSettings = {
  layerHeight: mm(0.2), outerLineWidth: mm(0.42), innerLineWidth: mm(0.45),
  wallCount: 2, topShellLayers: 5, topSurfacePattern: "monotonic", seamPosition: "aligned",
};

// ---- studio -----------------------------------------------------------------

export const LOOK_IDS = ["studio", "dark", "gradient", "rim", "raking"] as const;
export type LookId = (typeof LOOK_IDS)[number];

export type LightColor = { kind: "rgb"; rgb: Rgb } | { kind: "kelvin"; kelvin: Kelvin };

interface LightBase {
  id: string; // stable across edits; panels and the viewport diff key on it
  name: string;
  on: boolean;
  /** Spherical placement about the studio aim point (scene.ts owns the aim:
   *  part centre at floor-resting height), in the azimuth convention at the
   *  top of this file. The photographer's vocabulary is the storage
   *  vocabulary, with no Cartesian copy to keep in sync. */
  azimuth: Degrees;
  elevation: Degrees;
  distance: Metres;
  /** Softbox size. An ellipse is inscribed in width x height. */
  shape: "rect" | "ellipse";
  width: Metres;
  height: Metres;
  color: LightColor;
  /** Light-link: illuminate the part only, never the backdrop (render.py
   *  `only=part`). Preview gets this free via its bake; Cycles natively. */
  partOnly: boolean;
}
export interface AreaLight extends LightBase {
  kind: "area";
  powerW: Watts;      // true watts; the old 1/40 "room watts" scale is
                      // applied once, in presets, when rigs are transcribed
  spreadDeg: Degrees; // Cycles area spread; 180 = hemisphere
}
export interface ScrimLight extends LightBase {
  kind: "scrim"; // emissive card, vertical gradient, camera-invisible
  topRadiance: number;
  bottomRadiance: number;
}
export type StudioLight = AreaLight | ScrimLight;

/** Default seamless paper / matte tabletop surface grain on the studio backdrop. */
export const DEFAULT_BACKDROP_TEXTURE = 0.4;

export interface Studio {
  lights: StudioLight[];
  /** Linear albedo, roughness and 0..1 surface texture (paper tooth, tonal clouding, roughness breakup) of the sweep. */
  backdrop: { color: Rgb; roughness: number; texture: number };
  world: { hdrId: string; strength: number; rotationDeg: Degrees };
  /** Reflector ring on the table that only glossy reflections see: the camera,
   *  the backdrop and shadows never do. The gradient and rim looks read wall
   *  orientation off it. Both renderers build it (scene.ts FloorCardRing).
   *  `azimuth` is the key side, in the convention at the top of this file. */
  floorCards: { keySide: number; farSide: number; azimuth: Degrees } | null;
}

// ---- camera, pose, output ----------------------------------------------------

export interface CameraSetup {
  /** Orbit about `target`, Blender frame, same azimuth convention as lights.
   *  OrbitControls is only an editor for these four numbers (viewport.ts);
   *  it owns no camera state. */
  azimuth: Degrees;
  elevation: Degrees;
  distance: Metres;
  target: Vec3;
  focalMm: Mm;            // 36 mm sensor, fit AUTO (scene.ts solveCamera)
  fStop: number;
  /** Focus picked by clicking the part, stored in part-local metres so a
   *  pose change keeps focus on the same physical point. Null = target. */
  focusPartPoint: Vec3 | null;
}

export const REST_FACES = ["plate", "top", "front", "back", "left", "right"] as const;
export interface Pose {
  turntableDeg: Degrees;
  /** Which printed face rests on the floor. "plate" = as printed. Any other
   *  face re-poses and re-centres on the floor (scene.ts solvePose). Faces
   *  are named as seen from the default camera, which looks towards +Y at
   *  the part as printed: front is the -Y face, left the -X face. */
  restFace: (typeof REST_FACES)[number];
}

// ---- props -------------------------------------------------------------------------

/**
 * What a prop is made of. The primitives are Blender's, 1 m across before
 * `size`: a cube from -0.5 to 0.5, a cylinder of radius 0.5 and depth 1 along
 * Z, a UV sphere of radius 0.5, and a plane 1 m square in XY. "mesh" is a
 * file imported this session (scene.ts PropGeometry); the document names it
 * by `mesh` and never holds its triangles.
 */
export const PROP_SHAPES = ["cube", "cylinder", "sphere", "plane", "mesh"] as const;
export type PropShape = (typeof PROP_SHAPES)[number];

export interface StudioProp {
  id: string; // stable across edits, as a light's
  name: string;
  on: boolean;
  shape: PropShape;
  /** For "mesh": the imported mesh's id (Booth.addPropMesh). Null for a primitive. */
  mesh: string | null;
  /** Per-axis factor on the shape's own mesh, which Blender bakes into the
   *  vertices when an add operator gets size, radius or depth. `scale` multiplies it. */
  size: Vec3;
  /** Around a cylinder or a sphere. Sides turn smooth above 12, as Blender's auto smooth at 30 degrees does. */
  segments: number;
  /** Blender frame: the object's origin, its rotation as an XYZ Euler, and its scale. */
  location: Vec3;
  rotationDeg: [Degrees, Degrees, Degrees];
  scale: [number, number, number];
  /** Principled BSDF at factory settings but for these: linear base colour and roughness. */
  color: Rgb;
  roughness: number;
}

/** Blender's AgX looks. "medium-high-contrast" is what the reference stills use. */
export const AGX_LOOKS = ["none", "punchy", "low-contrast", "medium-low-contrast", "medium-high-contrast", "high-contrast"] as const;
export type AgxLook = (typeof AGX_LOOKS)[number];

export const OPTICS_PRESET_IDS = ["clean", "studio-dslr", "macro", "desk-phone"] as const;
export type OpticsPresetId = (typeof OPTICS_PRESET_IDS)[number];

/**
 * Camera lens and sensor imperfections applied during development (film.ts and
 * the viewport display pass). All zeros leave Cycles + AgX untouched.
 */
export interface FilmOptics {
  /** 0..1 sensor ISO grain: luminance + subtle chroma, strongest in shadows. */
  grain: number;
  /** 0..1 optical highlight bloom and wide veiling glare, in linear HDR before AgX. */
  glare: number;
  /** 0..1 optical corner falloff (cos^4-like lens shading), in linear light before AgX. */
  vignette: number;
  /** 0..1 lateral chromatic aberration (radial R/B fringe), in linear light before AgX. */
  chromatic: number;
  /** 0..1 optical lens softness (subtle radial MTF falloff), in linear light before AgX. */
  softness: number;
  /** -1..1 white-balance drift from cool to warm, in linear light before AgX. */
  warmth: number;
}
export const CLEAN_FILM_OPTICS: FilmOptics = {
  grain: 0, glare: 0, vignette: 0, chromatic: 0, softness: 0, warmth: 0,
};
/** Default camera look: subtle studio lens and sensor imperfections ("Studio camera" profile). */
export const DEFAULT_FILM_OPTICS: FilmOptics = { ...OPTICS_PRESETS["studio-dslr"].optics };

export interface OutputSetup {
  /** Crop frame in the preview, frame of the photo. Pixel size is derived in compileScene. */
  aspect: { w: number; h: number };
  longEdgePx: number;
  samples: number;            // engine-agnostic target (Cycles or raster)
  /** Sampling stops after this many seconds and the photo is developed from what has been sampled. 0 means no limit, as Blender's time_limit. */
  timeLimitS: number;
  transparentBackground: boolean;
  viewTransform: { kind: "agx"; look: AgxLook };
  denoise: boolean;
  optics: FilmOptics;
}

// ---- boundary ----------------------------------------------------------------

/** A rejected document. `path` names the offending field, `fields.like[3].this`. */
export class DocumentError extends Error {
  readonly path: string;
  constructor(path: string, problem: string) {
    super(`${path}: ${problem}`);
    this.name = "DocumentError";
    this.path = path;
  }
}

type Obj = Record<string, unknown>;
function fail(path: string, problem: string): never {
  throw new DocumentError(path, problem);
}
const at = (path: string, key: string | number): string =>
  typeof key === "number" ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`;

function isObject(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function object(v: unknown, path: string): Obj {
  return isObject(v) ? v : fail(path, "expected an object");
}
function array(v: unknown, path: string, length?: number): unknown[] {
  if (!Array.isArray(v)) return fail(path, "expected an array");
  if (length !== undefined && v.length !== length) return fail(path, `expected ${length} items, got ${v.length}`);
  return v;
}
/**
 * What a number may be. `min`, `max`, `gt` and `int` are enforced by
 * parseDocument. `step` and `slider` only steer a slider: a slider spans
 * `slider` (or the hard range when it is finite) while a typed value may use
 * the whole hard range, because a field like power is valid up to a million
 * watts and no slider should travel that far.
 */
export interface Bounds {
  readonly min?: number;
  readonly max?: number;
  readonly gt?: number;
  readonly int?: boolean;
  readonly step?: number;
  readonly slider?: { readonly min: number; readonly max: number };
}

const UNIT = { min: 0, max: 1, step: 0.01 } as const;

/** Every numeric range in the document, written once. The panels' sliders read this table too. */
export const BOUNDS = {
  layerHeight: { min: 0.04, max: 1, step: 0.01, slider: { min: 0.05, max: 0.4 } },
  lineWidth: { min: 0.1, max: 2, step: 0.01, slider: { min: 0.2, max: 1 } },
  wallCount: { int: true, min: 1, max: 20, step: 1, slider: { min: 1, max: 8 } },
  topShellLayers: { int: true, min: 0, max: 50, step: 1, slider: { min: 0, max: 12 } },

  ior: { min: 1, max: 3, step: 0.01 },
  anisotropy: UNIT,
  roughness: UNIT,
  subsurface: UNIT,
  vary: { min: 0, max: 2, step: 0.01 },
  gloss: UNIT,
  tool: { min: 0, max: 63, int: true },
  paletteSize: { min: 1, max: 8, int: true },
  imperfection: UNIT,
  coolingTauS: { gt: 0, max: 3600, step: 0.5, slider: { min: 1, max: 60 } },
  fanCooling: { min: 0, max: 20, step: 0.05, slider: { min: 0, max: 3 } },

  kelvin: { min: 1000, max: 40000, step: 50, slider: { min: 2000, max: 12000 } },
  azimuth: { min: -360, max: 360, step: 1, slider: { min: -180, max: 180 } },
  elevation: { min: -90, max: 90, step: 1 },
  lightDistance: { gt: 0, max: 100, step: 0.01, slider: { min: 0.3, max: 4 } },
  lightSize: { gt: 0, max: 100, step: 0.01, slider: { min: 0.05, max: 3 } },
  powerW: { min: 0, max: 1e6, step: 0.1, slider: { min: 0, max: 60 } },
  spreadDeg: { min: 1, max: 180, step: 1 },
  radiance: { min: 0, max: 1e6, step: 0.05, slider: { min: 0, max: 8 } },
  colorChannel: { min: 0 },
  backdropRoughness: UNIT,
  backdropTexture: UNIT,
  worldStrength: { min: 0, max: 1e4, step: 0.005, slider: { min: 0, max: 1 } },
  worldRotationDeg: { min: -360, max: 360, step: 1, slider: { min: -180, max: 180 } },

  cameraDistance: { gt: 0, max: 1000, step: 0.01, slider: { min: 0.02, max: 4 } },
  focalMm: { min: 8, max: 800, step: 1, slider: { min: 14, max: 200 } },
  fStop: { min: 0.7, max: 64 },
  turntableDeg: { min: -3600, max: 3600, step: 1, slider: { min: -180, max: 180 } },

  aspectSide: { gt: 0, max: 1000 },
  longEdgePx: { int: true, min: 16, max: 16384, step: 16, slider: { min: 512, max: 6144 } },
  samples: { int: true, min: 1, max: 65536, step: 1, slider: { min: 16, max: 4096 } },
  timeLimitS: { int: true, min: 0, max: 86400, step: 1 },
  optics: UNIT,
  opticsWarmth: { min: -1, max: 1, step: 0.01 },

  propLocation: { min: -100, max: 100, step: 0.001, slider: { min: -1, max: 1 } },
  propRotationDeg: { min: -3600, max: 3600, step: 1, slider: { min: -180, max: 180 } },
  propSize: { gt: 0, max: 100, step: 0.001, slider: { min: 0.01, max: 2 } },
  propScale: { gt: 0, max: 1000, step: 0.01, slider: { min: 0.1, max: 4 } },
  propSegments: { int: true, min: 3, max: 256, step: 1, slider: { min: 3, max: 128 } },
  propRoughness: UNIT,
} as const satisfies Record<string, Bounds>;

function num(v: unknown, path: string, b: Bounds = {}): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fail(path, "expected a finite number");
  if (b.int && !Number.isInteger(v)) return fail(path, `expected an integer, got ${v}`);
  if (b.min !== undefined && v < b.min) return fail(path, `must be at least ${b.min}, got ${v}`);
  if (b.max !== undefined && v > b.max) return fail(path, `must be at most ${b.max}, got ${v}`);
  if (b.gt !== undefined && v <= b.gt) return fail(path, `must be greater than ${b.gt}, got ${v}`);
  return v;
}
function text(v: unknown, path: string): string {
  return typeof v === "string" && v !== "" ? v : fail(path, "expected a non-empty string");
}
function bool(v: unknown, path: string): boolean {
  return typeof v === "boolean" ? v : fail(path, "expected true or false");
}
function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  for (const a of allowed) if (a === v) return a;
  return fail(path, `expected one of ${allowed.join(", ")}, got ${JSON.stringify(v)}`);
}
function vec3(v: unknown, path: string): Vec3 {
  const a = array(v, path, 3);
  return [m(num(a[0], at(path, 0))), m(num(a[1], at(path, 1))), m(num(a[2], at(path, 2)))];
}
function rgb(v: unknown, path: string): Rgb {
  const a = array(v, path, 3);
  return [num(a[0], at(path, 0), BOUNDS.colorChannel), num(a[1], at(path, 1), BOUNDS.colorChannel), num(a[2], at(path, 2), BOUNDS.colorChannel)];
}
function parseSlicing(v: unknown, path: string): SliceSettings {
  const o = object(v, path);
  return {
    layerHeight: mm(num(o.layerHeight, at(path, "layerHeight"), BOUNDS.layerHeight)),
    outerLineWidth: mm(num(o.outerLineWidth, at(path, "outerLineWidth"), BOUNDS.lineWidth)),
    innerLineWidth: mm(num(o.innerLineWidth, at(path, "innerLineWidth"), BOUNDS.lineWidth)),
    wallCount: num(o.wallCount, at(path, "wallCount"), BOUNDS.wallCount),
    topShellLayers: num(o.topShellLayers, at(path, "topShellLayers"), BOUNDS.topShellLayers),
    topSurfacePattern: oneOf(o.topSurfacePattern, at(path, "topSurfacePattern"), TOP_SURFACE_PATTERNS),
    seamPosition: oneOf(o.seamPosition, at(path, "seamPosition"), SEAM_POSITIONS),
  };
}

function parseRecipe(v: unknown, path: string): FilamentRecipe {
  const o = object(v, path);
  const hex = o.colorHex;
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) fail(at(path, "colorHex"), `expected #rrggbb, got ${JSON.stringify(hex)}`);
  const rp = at(path, "roughness");
  const r = object(o.roughness, rp);
  return {
    colorHex: hex,
    ior: num(o.ior, at(path, "ior"), BOUNDS.ior),
    anisotropy: num(o.anisotropy, at(path, "anisotropy"), BOUNDS.anisotropy),
    roughness: {
      0: num(r[0], at(rp, 0), BOUNDS.roughness), 1: num(r[1], at(rp, 1), BOUNDS.roughness),
      2: num(r[2], at(rp, 2), BOUNDS.roughness), 3: num(r[3], at(rp, 3), BOUNDS.roughness),
    },
    vary: num(o.vary, at(path, "vary"), BOUNDS.vary),
    peiRough: num(o.peiRough, at(path, "peiRough"), BOUNDS.roughness),
    peiFarRough: num(o.peiFarRough, at(path, "peiFarRough"), BOUNDS.roughness),
    // Setups saved before subsurface existed have no such field. They stay opaque and version 1.
    subsurface: o.subsurface === undefined ? 0 : num(o.subsurface, at(path, "subsurface"), BOUNDS.subsurface),
  };
}

function parseImperfections(v: unknown, path: string): Imperfections {
  const o = object(v, path);
  return {
    heatGloss: num(o.heatGloss, at(path, "heatGloss"), BOUNDS.imperfection),
    softLines: num(o.softLines, at(path, "softLines"), BOUNDS.imperfection),
    speedGloss: num(o.speedGloss, at(path, "speedGloss"), BOUNDS.imperfection),
    tauS: num(o.tauS, at(path, "tauS"), BOUNDS.coolingTauS),
    fanCooling: num(o.fanCooling, at(path, "fanCooling"), BOUNDS.fanCooling),
    // Setups saved before surfaceWear and dust existed take the defaults and stay version 1.
    surfaceWear: o.surfaceWear === undefined ? DEFAULT_IMPERFECTIONS.surfaceWear : num(o.surfaceWear, at(path, "surfaceWear"), BOUNDS.imperfection),
    dust: o.dust === undefined ? DEFAULT_IMPERFECTIONS.dust : num(o.dust, at(path, "dust"), BOUNDS.imperfection),
    overlay: oneOf(o.overlay, at(path, "overlay"), OVERLAYS),
  };
}

function parseFinish(v: unknown, path: string): FilamentFinish {
  const o = object(v, path);
  const presetId = o.presetId === null ? null : oneOf(o.presetId, at(path, "presetId"), FILAMENT_PRESET_IDS);
  return {
    presetId,
    recipe: parseRecipe(o.recipe, at(path, "recipe")),
    gloss: num(o.gloss, at(path, "gloss"), BOUNDS.gloss),
  };
}

function parsePalette(v: unknown, path: string): FilamentChoice["palette"] {
  if (v == null) return null;
  const o = object(v, path);
  const items = array(o.slots, at(path, "slots"));
  num(items.length, at(path, "slots"), BOUNDS.paletteSize);
  const seen = new Set<number>();
  const slots = items.map((item, index) => {
    const key = at(at(path, "slots"), index);
    const tool = num(object(item, key).tool, at(key, "tool"), BOUNDS.tool);
    if (seen.has(tool)) fail(at(key, "tool"), "duplicate tool");
    seen.add(tool);
    return { tool, ...parseFinish(item, key) };
  });
  return { source: text(o.source, at(path, "source")), slots };
}

function parseFilament(v: unknown, path: string): FilamentChoice {
  const o = object(v, path);
  return {
    ...parseFinish(o, path),
    palette: parsePalette(o.palette, at(path, "palette")),
    imperfections: parseImperfections(o.imperfections, at(path, "imperfections")),
    bed: oneOf(o.bed, at(path, "bed"), ["auto", ...BED_TYPES]),
  };
}

function parseColor(v: unknown, path: string): LightColor {
  const o = object(v, path);
  const kind = oneOf(o.kind, at(path, "kind"), ["rgb", "kelvin"] as const);
  if (kind === "rgb") return { kind, rgb: rgb(o.rgb, at(path, "rgb")) };
  return { kind, kelvin: kelvin(num(o.kelvin, at(path, "kelvin"), BOUNDS.kelvin)) };
}

function parseLight(v: unknown, path: string): StudioLight {
  const o = object(v, path);
  const kind = oneOf(o.kind, at(path, "kind"), ["area", "scrim"] as const);
  const base = {
    id: text(o.id, at(path, "id")),
    name: typeof o.name === "string" ? o.name : fail(at(path, "name"), "expected a string"),
    on: bool(o.on, at(path, "on")),
    azimuth: deg(num(o.azimuth, at(path, "azimuth"), BOUNDS.azimuth)),
    elevation: deg(num(o.elevation, at(path, "elevation"), BOUNDS.elevation)),
    distance: m(num(o.distance, at(path, "distance"), BOUNDS.lightDistance)),
    shape: oneOf(o.shape, at(path, "shape"), ["rect", "ellipse"] as const),
    width: m(num(o.width, at(path, "width"), BOUNDS.lightSize)),
    height: m(num(o.height, at(path, "height"), BOUNDS.lightSize)),
    color: parseColor(o.color, at(path, "color")),
    partOnly: bool(o.partOnly, at(path, "partOnly")),
  };
  if (kind === "area") {
    return {
      kind, ...base,
      powerW: watts(num(o.powerW, at(path, "powerW"), BOUNDS.powerW)),
      spreadDeg: deg(num(o.spreadDeg, at(path, "spreadDeg"), BOUNDS.spreadDeg)),
    };
  }
  return {
    kind, ...base,
    topRadiance: num(o.topRadiance, at(path, "topRadiance"), BOUNDS.radiance),
    bottomRadiance: num(o.bottomRadiance, at(path, "bottomRadiance"), BOUNDS.radiance),
  };
}

function parseStudio(v: unknown, path: string): Studio {
  const o = object(v, path);
  const lp = at(path, "lights");
  const lights = array(o.lights, lp).map((l, i) => parseLight(l, at(lp, i)));
  const seen = new Set<string>();
  lights.forEach((l, i) => {
    if (seen.has(l.id)) fail(at(at(lp, i), "id"), `duplicate light id ${JSON.stringify(l.id)}`);
    seen.add(l.id);
  });
  const bp = at(path, "backdrop");
  const b = object(o.backdrop, bp);
  const wp = at(path, "world");
  const w = object(o.world, wp);
  const fp = at(path, "floorCards");
  let floorCards: Studio["floorCards"] = null;
  if (o.floorCards !== null) {
    const f = object(o.floorCards, fp);
    floorCards = {
      keySide: num(f.keySide, at(fp, "keySide"), BOUNDS.radiance),
      farSide: num(f.farSide, at(fp, "farSide"), BOUNDS.radiance),
      azimuth: deg(num(f.azimuth, at(fp, "azimuth"), BOUNDS.azimuth)),
    };
  }
  return {
    lights,
    backdrop: {
      color: rgb(b.color, at(bp, "color")),
      roughness: num(b.roughness, at(bp, "roughness"), BOUNDS.backdropRoughness),
      // Setups saved before backdrop texture existed take the default and stay version 1.
      texture: b.texture === undefined ? DEFAULT_BACKDROP_TEXTURE : num(b.texture, at(bp, "texture"), BOUNDS.backdropTexture),
    },
    world: {
      hdrId: text(w.hdrId, at(wp, "hdrId")),
      strength: num(w.strength, at(wp, "strength"), BOUNDS.worldStrength),
      rotationDeg: deg(num(w.rotationDeg, at(wp, "rotationDeg"), BOUNDS.worldRotationDeg)),
    },
    floorCards,
  };
}

function parseCamera(v: unknown, path: string): CameraSetup {
  const o = object(v, path);
  return {
    azimuth: deg(num(o.azimuth, at(path, "azimuth"), BOUNDS.azimuth)),
    elevation: deg(num(o.elevation, at(path, "elevation"), BOUNDS.elevation)),
    distance: m(num(o.distance, at(path, "distance"), BOUNDS.cameraDistance)),
    target: vec3(o.target, at(path, "target")),
    focalMm: mm(num(o.focalMm, at(path, "focalMm"), BOUNDS.focalMm)),
    fStop: num(o.fStop, at(path, "fStop"), BOUNDS.fStop),
    focusPartPoint: o.focusPartPoint === null ? null : vec3(o.focusPartPoint, at(path, "focusPartPoint")),
  };
}

function parsePose(v: unknown, path: string): Pose {
  const o = object(v, path);
  return {
    turntableDeg: deg(num(o.turntableDeg, at(path, "turntableDeg"), BOUNDS.turntableDeg)),
    restFace: oneOf(o.restFace, at(path, "restFace"), REST_FACES),
  };
}

function parseFilmOptics(v: unknown, path: string): FilmOptics {
  const o = object(v, path);
  return {
    grain: num(o.grain, at(path, "grain"), BOUNDS.optics),
    glare: num(o.glare, at(path, "glare"), BOUNDS.optics),
    vignette: num(o.vignette, at(path, "vignette"), BOUNDS.optics),
    chromatic: num(o.chromatic, at(path, "chromatic"), BOUNDS.optics),
    softness: num(o.softness, at(path, "softness"), BOUNDS.optics),
    warmth: num(o.warmth, at(path, "warmth"), BOUNDS.opticsWarmth),
  };
}

function parseOutput(v: unknown, path: string): OutputSetup {
  const o = object(v, path);
  const ap = at(path, "aspect");
  const a = object(o.aspect, ap);
  const vp = at(path, "viewTransform");
  const vt = object(o.viewTransform, vp);
  oneOf(vt.kind, at(vp, "kind"), ["agx"] as const);
  return {
    aspect: { w: num(a.w, at(ap, "w"), BOUNDS.aspectSide), h: num(a.h, at(ap, "h"), BOUNDS.aspectSide) },
    longEdgePx: num(o.longEdgePx, at(path, "longEdgePx"), BOUNDS.longEdgePx),
    samples: num(o.samples, at(path, "samples"), BOUNDS.samples),
    // Setups saved before the time limit existed have no such field. They take the default and stay version 1.
    timeLimitS: o.timeLimitS === undefined ? DEFAULT_PHOTO_TIME_LIMIT_S : num(o.timeLimitS, at(path, "timeLimitS"), BOUNDS.timeLimitS),
    transparentBackground: bool(o.transparentBackground, at(path, "transparentBackground")),
    viewTransform: { kind: "agx", look: oneOf(vt.look, at(vp, "look"), AGX_LOOKS) },
    denoise: bool(o.denoise, at(path, "denoise")),
    // Setups saved before optics existed have no such field. They take the default studio camera look and stay version 1.
    optics: o.optics === undefined ? { ...DEFAULT_FILM_OPTICS } : parseFilmOptics(o.optics, at(path, "optics")),
  };
}

function triple(v: unknown, path: string, b: Bounds): [number, number, number] {
  const a = array(v, path, 3);
  return [num(a[0], at(path, 0), b), num(a[1], at(path, 1), b), num(a[2], at(path, 2), b)];
}

function parseProp(v: unknown, path: string): StudioProp {
  const o = object(v, path);
  const shape = oneOf(o.shape, at(path, "shape"), PROP_SHAPES);
  const mesh = o.mesh === null ? null : text(o.mesh, at(path, "mesh"));
  if (shape === "mesh" && mesh === null) fail(at(path, "mesh"), "a mesh prop names its mesh");
  if (shape !== "mesh" && mesh !== null) fail(at(path, "mesh"), `a ${shape} has no mesh: expected null`);
  const [lx, ly, lz] = triple(o.location, at(path, "location"), BOUNDS.propLocation);
  const [sx, sy, sz] = triple(o.size, at(path, "size"), BOUNDS.propSize);
  const [rx, ry, rz] = triple(o.rotationDeg, at(path, "rotationDeg"), BOUNDS.propRotationDeg);
  return {
    id: text(o.id, at(path, "id")),
    name: typeof o.name === "string" ? o.name : fail(at(path, "name"), "expected a string"),
    on: bool(o.on, at(path, "on")),
    shape,
    mesh,
    size: [m(sx), m(sy), m(sz)],
    segments: num(o.segments, at(path, "segments"), BOUNDS.propSegments),
    location: [m(lx), m(ly), m(lz)],
    rotationDeg: [deg(rx), deg(ry), deg(rz)],
    scale: triple(o.scale, at(path, "scale"), BOUNDS.propScale),
    color: rgb(o.color, at(path, "color")),
    roughness: num(o.roughness, at(path, "roughness"), BOUNDS.propRoughness),
  };
}

function parseProps(v: unknown, path: string): StudioProp[] {
  // Setups saved before props existed have no such field. They have no props and stay version 1.
  if (v === undefined) return [];
  const props = array(v, path).map((p, i) => parseProp(p, at(path, i)));
  const seen = new Set<string>();
  props.forEach((p, i) => {
    if (seen.has(p.id)) fail(at(at(path, i), "id"), `duplicate prop id ${JSON.stringify(p.id)}`);
    seen.add(p.id);
  });
  return props;
}

/** Boundary check for imported/persisted JSON. Throws a DocumentError naming
 *  the field path. Everything past this trusts the types. Unknown fields are
 *  dropped. Only version 1 exists; a later format adds a migration here. */
export function parseDocument(json: unknown): BoothDocument {
  const o = object(json, "document");
  const version = o.version;
  if (version !== DOC_VERSION) fail("version", `unsupported document version ${JSON.stringify(version)}`);
  return {
    version: DOC_VERSION,
    slicing: parseSlicing(o.slicing, "slicing"),
    filament: parseFilament(o.filament, "filament"),
    studio: parseStudio(o.studio, "studio"),
    lookBase: o.lookBase === null ? null : oneOf(o.lookBase, "lookBase", LOOK_IDS),
    camera: parseCamera(o.camera, "camera"),
    pose: parsePose(o.pose, "pose"),
    output: parseOutput(o.output, "output"),
    props: parseProps(o.props, "props"),
  };
}

/** Five minutes: a full-size photo of a big part otherwise runs for half an hour. */
export const DEFAULT_PHOTO_TIME_LIMIT_S = 300;

/** PETG Basic under the studio look and the hero_light camera, sized for a marketplace listing:
 *  square at 1600 px, which Amazon recommends for its zoom, and 32 samples, which hold up there. */
export function defaultDocument(): BoothDocument {
  return {
    version: DOC_VERSION,
    slicing: { ...DEFAULT_SLICE },
    filament: {
      palette: null,
      presetId: "petg-basic",
      recipe: structuredClone(FILAMENT_PRESETS["petg-basic"].recipe),
      gloss: DEFAULT_GLOSS,
      imperfections: { ...DEFAULT_IMPERFECTIONS },
      bed: "auto",
    },
    studio: structuredClone(LOOK_PRESETS.studio.studio),
    lookBase: "studio",
    camera: {
      azimuth: deg(0), elevation: deg(22), distance: m(0.8),
      target: [m(0), m(0), m(0.09)],
      focalMm: mm(85), fStop: 11, focusPartPoint: null,
    },
    pose: { turntableDeg: deg(0), restFace: "plate" },
    output: {
      aspect: { w: 1, h: 1 }, longEdgePx: 1600, samples: 32, timeLimitS: DEFAULT_PHOTO_TIME_LIMIT_S,
      transparentBackground: false,
      viewTransform: { kind: "agx", look: "medium-high-contrast" },
      denoise: true,
      optics: { ...DEFAULT_FILM_OPTICS },
    },
    props: [],
  };
}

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
