import {
  AGX_LOOKS, BOUNDS, LOOK_IDS, OPTICS_PRESET_IDS, REST_FACES, deg,
  type AgxLook, type FilmOptics, type LookId, type OpticsPresetId, type Pose,
} from "../document";
import { applyLook, applyOpticsPreset } from "../edits";
import { ASPECT_PRESETS, LOOK_PRESETS, OPTICS_PRESETS } from "../presets";
import { Fold, Group, Scope, Segmented, Select, Slider, Switch, type Option } from "./controls";
import { linear, logarithmic } from "./mappings";
import { useDoc, useEdit, useLookModified, useScene } from "./hooks";
import { Icon } from "./icons";
import { DEFAULTS, formatDuration, isSame, titleCase } from "./model";

const TURNTABLE = linear(BOUNDS.turntableDeg);
const LONG_EDGE = linear(BOUNDS.longEdgePx);
const SAMPLES = logarithmic(BOUNDS.samples);
const OPTICS = linear(BOUNDS.optics);
const OPTICS_WARMTH = linear(BOUNDS.opticsWarmth);

const OPTICS_OPTIONS: Option<OpticsPresetId>[] = OPTICS_PRESET_IDS.map((id) => ({ value: id, label: OPTICS_PRESETS[id].label }));

function opticsPresetOf(optics: FilmOptics): OpticsPresetId | null {
  return OPTICS_PRESET_IDS.find((id) => isSame(optics, OPTICS_PRESETS[id].optics)) ?? null;
}

/** The limits on offer, in seconds. 0 is no limit. */
const TIME_LIMITS_S = [0, 30, 60, 120, 300, 600, 1200, 1800, 3600] as const;

/** The offered limits, plus the stored one when it is not among them (an imported setup), so it shows and survives. */
function timeLimitOptions(storedS: number): Option<string>[] {
  const seconds = TIME_LIMITS_S.includes(storedS as (typeof TIME_LIMITS_S)[number])
    ? [...TIME_LIMITS_S]
    : [...TIME_LIMITS_S, storedS].sort((a, b) => a - b);
  return seconds.map((s) => ({ value: String(s), label: s === 0 ? "No limit" : formatDuration(s) }));
}

const FACE_LABELS: Record<Pose["restFace"], string> = {
  plate: "Plate, as printed", top: "Top", front: "Front", back: "Back", left: "Left", right: "Right",
};
const FACES: Option<Pose["restFace"]>[] = REST_FACES.map((value) => ({ value, label: FACE_LABELS[value] }));
const CONTRASTS: Option<AgxLook>[] = AGX_LOOKS.map((value) => ({ value, label: titleCase(value) }));
const LOOKS: Option<LookId>[] = LOOK_IDS.map((id) => ({ value: id, label: LOOK_PRESETS[id].label }));

/** Named quality levels over the sample count. A count between them shows no level picked. */
export const QUALITY_LEVELS = [
  { value: "16", label: "Draft" }, { value: "32", label: "Standard" }, { value: "128", label: "High" }, { value: "512", label: "Best" },
] as const satisfies readonly Option<string>[];

// ---- shape ------------------------------------------------------------------------

type Aspect = { w: number; h: number };
const ASPECTS: Option<string>[] = ASPECT_PRESETS.map((a) => ({ value: a.label, label: a.label }));

/** The preset whose ratio matches, in either orientation. */
function presetOf(aspect: Aspect): string | null {
  const match = ASPECT_PRESETS.find((p) => (p.w === aspect.w && p.h === aspect.h) || (p.w === aspect.h && p.h === aspect.w));
  return match?.label ?? null;
}

/** A preset keeps the frame's orientation: a landscape frame stays landscape when the ratio changes.
 *  A square frame has none, so it takes the preset as labelled. */
function applyAspect(label: string, current: Aspect): Aspect {
  const preset = ASPECT_PRESETS.find((p) => p.label === label);
  if (preset === undefined) return current;
  if (current.w === current.h) return { w: preset.w, h: preset.h };
  const short = Math.min(preset.w, preset.h);
  const long = Math.max(preset.w, preset.h);
  return current.w > current.h ? { w: long, h: short } : { w: short, h: long };
}

const orientation = (a: Aspect): string => (a.w === a.h ? "square" : a.w > a.h ? "landscape" : "portrait");

// ---- panels -----------------------------------------------------------------------

export function PosePanel() {
  const { pose } = useDoc();
  const edit = useEdit();
  return (
    <>
      <Slider label="Turntable" unit="°" mapping={TURNTABLE} value={pose.turntableDeg} defaultValue={DEFAULTS.pose.turntableDeg}
        hint="Turns the part where it stands. The camera and lights stay put."
        onChange={(v) => { edit((d) => { d.pose.turntableDeg = deg(v); }); }} />
      <Select label="Rest face" value={pose.restFace} options={FACES}
        hint="Which face of the print lies on the floor."
        onChange={(face) => { edit((d) => { d.pose.restFace = face; }); }} />
    </>
  );
}

/**
 * What the photo looks like and what comes out: the look, the frame's shape,
 * quality, size and a transparent background. The choices a seller makes for
 * every photo are here, open; the rest is folded under "More photo settings".
 */
export function PhotoPanel() {
  const doc = useDoc();
  const { output } = doc;
  const { film } = useScene();
  const edit = useEdit();
  const lookModified = useLookModified();
  const aspect = presetOf(output.aspect);
  const quality = QUALITY_LEVELS.find((q) => Number(q.value) === output.samples)?.value ?? null;

  return (
    <>
      <div className="look-row">
        <Segmented label="Look" value={doc.lookBase} options={LOOKS} marked={lookModified ? doc.lookBase : null}
          hint={lookModified ? "Sets lights, backdrop and world together. Yours differ from this look now." : "Sets lights, backdrop and world together."}
          onChange={(id) => { edit(applyLook(id)); }} />
      </div>

      <div className="shape-row">
        <Segmented label="Shape" value={aspect} options={ASPECTS}
          hint={`${aspect ?? `${output.aspect.w}:${output.aspect.h}`} ${orientation(output.aspect)}, ${film.width} by ${film.height} px.`}
          onChange={(label) => { edit((d) => { d.output.aspect = applyAspect(label, d.output.aspect); }); }} />
        <button type="button" className="btn rotate-frame" disabled={output.aspect.w === output.aspect.h}
          aria-label="Rotate the frame between portrait and landscape"
          onClick={() => { edit((d) => { d.output.aspect = { w: d.output.aspect.h, h: d.output.aspect.w }; }); }}>
          <Icon name="rotate" />Rotate
        </button>
      </div>

      <Segmented label="Quality" value={quality} options={QUALITY_LEVELS}
        hint={`${output.samples} samples. Higher is cleaner and takes longer.`}
        onChange={(v) => { edit((d) => { d.output.samples = Number(v); }); }} />

      <Slider label="Long edge" unit="px" mapping={LONG_EDGE} value={output.longEdgePx} defaultValue={DEFAULTS.output.longEdgePx}
        hint="1600 px suits a marketplace listing; go larger for print."
        onChange={(v) => { edit((d) => { d.output.longEdgePx = v; }); }} />

      <Switch label="Transparent background" checked={output.transparentBackground}
        hint="Keeps the part and its shadow; drops the backdrop."
        onChange={(on) => { edit((d) => { d.output.transparentBackground = on; }); }} />

      <Fold title="More photo settings">
        <Slider label="Samples" mapping={SAMPLES} value={output.samples} defaultValue={DEFAULTS.output.samples}
          hint="Render passes per pixel. More means less noise and a longer wait."
          onChange={(v) => { edit((d) => { d.output.samples = v; }); }} />
        <Select label="Time limit" value={String(output.timeLimitS)} options={timeLimitOptions(output.timeLimitS)}
          hint="The longest a photo may take. When time is up it uses the samples taken so far."
          onChange={(s) => { edit((d) => { d.output.timeLimitS = Number(s); }); }} />
        <Switch label="Denoise" checked={output.denoise}
          hint="Cleans leftover noise from the finished photo, so fewer samples look clean."
          onChange={(on) => { edit((d) => { d.output.denoise = on; }); }} />
        <Select label="Contrast" value={output.viewTransform.look} options={CONTRASTS}
          hint="The AgX contrast curve used to develop the photo."
          onChange={(look) => { edit((d) => { d.output.viewTransform = { kind: "agx", look }; }); }} />
        <Scope name="Lens and film">
          <Group title="Lens and film">
            <Select label="Profile" value={opticsPresetOf(output.optics) ?? ""} options={OPTICS_OPTIONS}
              hint="Copies a camera's subtle lens and sensor flaws into the sliders below. Clean adds none."
              onChange={(id) => { edit(applyOpticsPreset(id)); }} />
            <Slider label="Grain" mapping={OPTICS} value={output.optics.grain} defaultValue={DEFAULTS.output.optics.grain}
              hint="Sensor grain, strongest in the shadows."
              onChange={(v) => { edit((d) => { d.output.optics.grain = v; }); }} />
            <Slider label="Glare" mapping={OPTICS} value={output.optics.glare} defaultValue={DEFAULTS.output.optics.glare}
              hint="A soft glow around bright highlights."
              onChange={(v) => { edit((d) => { d.output.optics.glare = v; }); }} />
            <Slider label="Vignette" mapping={OPTICS} value={output.optics.vignette} defaultValue={DEFAULTS.output.optics.vignette}
              hint="Darker corners, as a real lens gives."
              onChange={(v) => { edit((d) => { d.output.optics.vignette = v; }); }} />
            <Slider label="Chromatic" mapping={OPTICS} value={output.optics.chromatic} defaultValue={DEFAULTS.output.optics.chromatic}
              hint="Faint red and blue fringes towards the edges."
              onChange={(v) => { edit((d) => { d.output.optics.chromatic = v; }); }} />
            <Slider label="Softness" mapping={OPTICS} value={output.optics.softness} defaultValue={DEFAULTS.output.optics.softness}
              hint="Sharp in the middle, slightly soft in the corners."
              onChange={(v) => { edit((d) => { d.output.optics.softness = v; }); }} />
            <Slider label="Warmth" mapping={OPTICS_WARMTH} value={output.optics.warmth} defaultValue={DEFAULTS.output.optics.warmth}
              hint="White balance, from cool to warm."
              onChange={(v) => { edit((d) => { d.output.optics.warmth = v; }); }} />
          </Group>
        </Scope>
      </Fold>
    </>
  );
}
