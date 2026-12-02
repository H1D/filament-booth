import {
  AGX_LOOKS, BOUNDS, OPTICS_PRESET_IDS, REST_FACES, deg,
  type AgxLook, type FilmOptics, type OpticsPresetId, type Pose,
} from "../document";
import { applyOpticsPreset, type Edit } from "../edits";
import type { BeadMesh } from "../print";
import { defaultFStopForPart } from "../scene";
import { ASPECT_PRESETS, OPTICS_PRESETS } from "../presets";
import { Fold, Group, Scope, Segmented, Select, Slider, Switch, type Option } from "./controls";
import { linear, logarithmic } from "./mappings";
import { useDoc, useEdit, useHost, usePhotoSession, useScene } from "./hooks";
import { Icon } from "./icons";
import { DEFAULTS, QUALITY_LEVELS, formatDuration, isSame, restoreOf, titleCase } from "./model";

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


// ---- shape ------------------------------------------------------------------------

type Aspect = { w: number; h: number };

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

/**
 * A change of the frame's shape. An aperture left at the part's default follows the frame, as opening
 * the part set it; one chosen by hand stays.
 */
function reshape(next: (a: Aspect) => Aspect, mesh: BeadMesh | null): Edit {
  return (d) => {
    const before = d.output.aspect;
    d.output.aspect = next(before);
    if (mesh !== null && d.camera.fStop === defaultFStopForPart(mesh, d.camera.focalMm, before)) {
      d.camera.fStop = defaultFStopForPart(mesh, d.camera.focalMm, d.output.aspect);
    }
  };
}

const orientation = (a: Aspect): string => (a.w === a.h ? "square" : a.w > a.h ? "landscape" : "portrait");

// ---- panels -----------------------------------------------------------------------

export function PosePanel() {
  const { pose } = useDoc();
  const edit = useEdit();
  return (
    <>
      <Slider label="Part angle" unit="°" mapping={TURNTABLE} value={pose.turntableDeg} defaultValue={DEFAULTS.pose.turntableDeg}
        hint="Which side of the part faces the camera; Turn on the preview steps it by 45°. Camera and lights stay put."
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
  const { film, part } = useScene();
  const mesh = part?.mesh ?? null;
  const edit = useEdit();
  const { booth, ui } = useHost();
  const aspect = presetOf(output.aspect);
  const { shots } = usePhotoSession();
  const last = shots.length === 0 ? null : shots[shots.length - 1];
  const quality = QUALITY_LEVELS.find((q) => Number(q.value) === output.samples) ?? null;
  const square = output.aspect.w === output.aspect.h;
  const portrait = output.aspect.h > output.aspect.w;
  const limit = output.timeLimitS === 0 ? "No time limit." : `A photo stops at the ${formatDuration(output.timeLimitS, true)} limit.`;
  // Each chip reads as the frame it gives now: in a portrait frame 3:2 is 2:3.
  const shapes: Option<string>[] = ASPECT_PRESETS.map((p) => {
    if (square || p.w === p.h) return { value: p.label, label: p.label };
    const long = Math.max(p.w, p.h), short = Math.min(p.w, p.h);
    return { value: p.label, label: portrait ? `${short}:${long}` : `${long}:${short}` };
  });

  return (
    <>
      <div className="shape-row">
        <Segmented label="Shape" value={aspect} options={shapes}
          hint={`${orientation(output.aspect)}, ${film.width} by ${film.height} px.`.replace(/^./, (c) => c.toUpperCase())}
          onChange={(label) => { edit(reshape((a) => applyAspect(label, a), mesh)); }} />
        {square ? null : (
          <button type="button" className="btn rotate-frame"
            onClick={() => { edit(reshape((a) => ({ w: a.h, h: a.w }), mesh)); }}>
            <Icon name="rotate" />{portrait ? "Make landscape" : "Make portrait"}
          </button>
        )}
      </div>

      <Segmented label="Quality" value={quality?.value ?? null} options={QUALITY_LEVELS}
        hint={qualityHint(output.samples, quality?.label ?? null, last, film.width * film.height, output.timeLimitS, limit)}
        onChange={(v) => { edit((d) => { d.output.samples = Number(v); }); }} />

      <Slider label="Long edge" unit="px" mapping={LONG_EDGE} value={output.longEdgePx} defaultValue={DEFAULTS.output.longEdgePx}
        hint={output.longEdgePx > 4000
          ? "The photo's longer side. This large takes much longer."
          : "The photo's longer side. 1600 px suits a listing."}
        onChange={(v) => { edit((d) => { d.output.longEdgePx = v; }); }} />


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
              onChange={(id) => {
              const custom = opticsPresetOf(output.optics) === null;
              const undo = restoreOf(booth.doc, ["output.optics"]);
              edit(applyOpticsPreset(id));
              if (custom) ui.toast(`Switched to the ${OPTICS_PRESETS[id].label} profile. It replaced your own lens and film sliders.`, () => { edit(undo); });
            }} />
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

/**
 * What a quality costs in time. Before the first photo, against Standard; after it, in seconds,
 * scaled by samples from how long the last photo took here, and whether the time limit will stop it.
 */
function qualityHint(samples: number, level: string | null, last: { readonly seconds: number; readonly photo: { readonly samples: number; readonly width: number; readonly height: number } } | null, pixels: number, limitS: number, limit: string): string {
  const named = level === null ? `Custom, ${samples} samples` : `${samples} samples`;
  if (last === null || last.photo.samples === 0) return `${named}. Against Standard, Draft takes half the time, High 4 times and Best 16. ${limit}`;
  // The time grows with both the samples and the pixels, against the last photo's.
  const estimate = last.seconds * (samples / last.photo.samples) * (pixels / Math.max(1, last.photo.width * last.photo.height));
  const over = limitS > 0 && estimate > limitS;
  return `${named}. About ${formatDuration(Math.max(1, estimate))} here, going by the last photo.${over ? ` That passes the limit, so it would stop early and be a little noisier.` : ` ${limit}`}`;
}
