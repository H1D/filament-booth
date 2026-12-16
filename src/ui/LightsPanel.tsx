import { useEffect, useId, useState } from "react";
import { BOUNDS, deg, kelvin, m, watts, type LightColor, type LookId, type StudioLight } from "../document";
import { addLight, patchLight, removeLight, type LightPatch } from "../edits";
import { kelvinToRgb } from "../scene";
import { kelvinTrack, hexToLinear, linearToHex, nearestKelvin } from "./color";
import { ColorField, Feedback, Fold, NumberField, Scope, Segmented, Select, Slider, Switch, type Option } from "./controls";
import { useFeedback, type SetFeedback } from "./feedback";
import { linear } from "./mappings";
import { useDoc, useEdit, useHost } from "./hooks";
import { Hint } from "./Hint";
import { Icon } from "./icons";
import { lookLight } from "./model";
import { Disclosure } from "./disclosure";

const AZIMUTH = linear(BOUNDS.azimuth);
const ELEVATION = linear(BOUNDS.elevation);
const DISTANCE = linear(BOUNDS.lightDistance);
const SIZE = linear(BOUNDS.lightSize);
const POWER = linear(BOUNDS.powerW);
const RADIANCE = linear(BOUNDS.radiance);
const SPREAD = linear(BOUNDS.spreadDeg);
const KELVIN = linear(BOUNDS.kelvin);

const KELVIN_TRACK = kelvinTrack(
  BOUNDS.kelvin.slider.min, BOUNDS.kelvin.slider.max,
);

const SHAPES: Option<StudioLight["shape"]>[] = [{ value: "rect", label: "Rectangle" }, { value: "ellipse", label: "Ellipse" }];
const COLOR_KINDS: Option<LightColor["kind"]>[] = [{ value: "kelvin", label: "Temperature" }, { value: "rgb", label: "Colour" }];

export function LightsPanel() {
  const doc = useDoc();
  const { booth } = useHost();
  const edit = useEdit();
  const [fresh, setFresh] = useState<string | null>(null);
  const addHint = useId();

  const add = (kind: StudioLight["kind"]) => {
    const before = new Set(doc.studio.lights.map((l) => l.id));
    edit(addLight(kind));
    const id = booth.doc.studio.lights.find((l) => !before.has(l.id))?.id ?? null;
    setFresh(id);
    // The new light opens; focus goes to it, not back to the Add button under it.
    if (id !== null) requestAnimationFrame(() => { document.querySelector<HTMLElement>(`[data-light="${id}"] .disclosure-toggle`)?.focus(); });
  };

  return (
    <>
      <ul className="lights" aria-label="Lights">
        {doc.studio.lights.map((light) => (
          <li key={light.id}>
            <LightRow light={light} base={doc.lookBase} startOpen={light.id === fresh} kindHint={addHint} />
          </li>
        ))}
      </ul>
      <Fold title="Add a light">
        <div className="actions">
          <button type="button" className="btn lights-add" aria-describedby={`${addHint}-kinds`} onClick={() => { add("area"); }}><Icon name="plus" />Add softbox</button>
          <button type="button" className="btn" aria-describedby={`${addHint}-kinds`} onClick={() => { add("scrim"); }}><Icon name="plus" />Add scrim</button>
          <Hint id={`${addHint}-kinds`} label="Light types" text="Set a softbox’s brightness in watts. For a scrim (a glowing diffuser), set the brightness of its top and bottom edges." />
        </div>
      </Fold>
    </>
  );
}

/** A scrim's bottom against its top, kept through a turn to 0 and back: its own, its last, the look's, else even. */
function fadeOf(light: Extract<StudioLight, { kind: "scrim" }>, baseline: StudioLight | null, last: number | null): number {
  if (light.topRadiance > 0) return light.bottomRadiance / light.topRadiance;
  if (last !== null) return last;
  if (baseline?.kind === "scrim" && baseline.topRadiance > 0) return baseline.bottomRadiance / baseline.topRadiance;
  return 1;
}

function colorKindChange(light: StudioLight, kind: LightColor["kind"]): LightColor {
  if (light.color.kind === kind) return light.color;
  return kind === "kelvin"
    ? { kind, kelvin: nearestKelvin(light.color.kind === "rgb" ? light.color.rgb : [1, 1, 1]) }
    : { kind, rgb: kelvinToRgb(light.color.kind === "kelvin" ? light.color.kelvin : 5600) };
}

function LightRow({ light, base, startOpen, kindHint }: { light: StudioLight; base: LookId | null; startOpen: boolean; kindHint: string }) {
  const edit = useEdit();
  const { booth, ui } = useHost();
  const [feedback, setFeedback] = useFeedback(light.kind === "area" ? light.powerW : light.topRadiance);
  const baseline = lookLight(base, light.id, light.kind);
  const patch = (p: LightPatch) => { edit(patchLight(light.id, p)); };
  // A scrim's last fade while it glowed, so turning it to 0 and back keeps its own top-to-bottom fade.
  const [lastFade, setLastFade] = useState<number | null>(null);
  const fadeNow = light.kind === "scrim" && light.topRadiance > 0 ? light.bottomRadiance / light.topRadiance : null;
  if (fadeNow !== null && fadeNow !== lastFade) setLastFade(fadeNow);

  useEffect(() => {
    if (startOpen) document.querySelector(`[data-light="${light.id}"]`)?.scrollIntoView({ block: "nearest" });
  }, [startOpen, light.id]);

  // The baseline is the same kind of light, so a shared field reads the same on both.
  const was = <K extends keyof StudioLight>(key: K): StudioLight[K] | undefined => baseline?.[key];

  return (
    <Disclosure className="light" open={startOpen} bodyClassName="light-body-wrap" describedBy={light.kind === "scrim" ? `${kindHint}-kinds` : undefined}
      attrs={{ "data-light": light.id, "data-off": !light.on || undefined }}
      head={<>
        <span className="light-name">{light.name || "Unnamed light"}</span>
        {light.kind === "scrim" ? <span className="light-meta"><span className="sr-only">, </span>scrim</span> : null}
        {/* The row opens the light's settings; the switch beside it is the light itself. */}
        <span className="sr-only"> settings</span>
      </>}
      below={feedback === null ? null : <Feedback id={`power-${light.id}-feedback`} text={feedback} />}
      tools={<div className="light-quick">
        {light.kind === "area" ? <PowerField light={light} onChange={(w) => { patch({ powerW: watts(w) }); }} onFeedback={setFeedback}
          describedBy={feedback === null ? undefined : `power-${light.id}-feedback`} /> : (
          // A scrim's brightness in its row too: its top, with the bottom kept in the same proportion.
          <NumberField name={`${light.name || "Unnamed light"}: brightness`} value={light.topRadiance} mapping={RADIANCE}
            className="light-power" onFeedback={setFeedback}
            describedBy={feedback === null ? undefined : `power-${light.id}-feedback`}
            onChange={(v) => { patch({ topRadiance: v, bottomRadiance: v * fadeOf(light, baseline, lastFade) }); }} />
        )}
        {/* Named for the light alone: the visible On or Off is its state, which the switch already says. */}
        <Switch label={light.name || "Unnamed light"} states={["On", "Off"]} checked={light.on} onChange={(on) => { patch({ on }); }} />
      </div>}>
      <Scope name={light.name || "Unnamed light"}>
        <div className="light-body">
          <div className="row">
            <label className="row-label" htmlFor={`name-${light.id}`}>Name</label>
            <input id={`name-${light.id}`} type="text" className="text" value={light.name} spellCheck={false}
              aria-label={`${light.name || "Unnamed light"}: name`} onChange={(e) => { const name = e.target.value; booth.continuous(() => { patch({ name }); }); }} />
          </div>
          {light.kind === "area" ? (
            <Slider label="Power" unit="W" mapping={POWER} value={light.powerW}
              defaultValue={baseline?.kind === "area" ? baseline.powerW : undefined}
              onChange={(v) => { patch({ powerW: watts(v) }); }} />
          ) : null}
          <Slider label="Height angle" unit="°" mapping={ELEVATION} value={light.elevation} defaultValue={was("elevation")}
            hint="How high the light stands. 90 is straight overhead."
            onChange={(v) => { patch({ elevation: deg(v) }); }} />
          <Slider label="Angle around" unit="°" mapping={AZIMUTH} value={light.azimuth} defaultValue={was("azimuth")}
            hint="Where around the part it stands. 0 is beside the camera, 90 to its right."
            onChange={(v) => { patch({ azimuth: deg(v) }); }} />
          <Slider label="Distance" unit="m" mapping={DISTANCE} value={light.distance} defaultValue={was("distance")}
            hint="Closer is brighter and softer."
            onChange={(v) => { patch({ distance: m(v) }); }} />
          {light.kind === "area" ? null : (
            <>
              <Slider label="Top brightness" mapping={RADIANCE} value={light.topRadiance}
                defaultValue={baseline?.kind === "scrim" ? baseline.topRadiance : undefined}
                hint="Brightness at the top edge of the scrim."
                onChange={(v) => { patch({ topRadiance: v }); }} />
              <Slider label="Bottom brightness" mapping={RADIANCE} value={light.bottomRadiance}
                defaultValue={baseline?.kind === "scrim" ? baseline.bottomRadiance : undefined}
                hint="Brightness at the bottom edge of the scrim."
                onChange={(v) => { patch({ bottomRadiance: v }); }} />
            </>
          )}
          <Slider label="Panel width" unit="m" mapping={SIZE} value={light.width} defaultValue={was("width")}
            onChange={(v) => { patch({ width: m(v) }); }} />
          <Slider label="Panel height" unit="m" mapping={SIZE} value={light.height} defaultValue={was("height")}
            onChange={(v) => { patch({ height: m(v) }); }} />
          <Select label="Shape" value={light.shape} options={SHAPES} onChange={(shape) => { patch({ shape }); }} />
          {light.kind === "area" ? (
            <Slider label="Spread" unit="°" mapping={SPREAD} value={light.spreadDeg}
              defaultValue={baseline?.kind === "area" ? baseline.spreadDeg : undefined}
              hint="How wide the beam fans out. 180 is a full half sphere; lower is tighter."
              onChange={(v) => { patch({ spreadDeg: deg(v) }); }} />
          ) : null}
          <LightColorControls light={light} onColor={(color) => { patch({ color }); }} />
          <Switch label="Part only" checked={light.partOnly} onChange={(partOnly) => { patch({ partOnly }); }}
            hint="Lights the part but not the backdrop. For rim strips that should not brighten the backdrop paper." />
          <button type="button" className="btn quiet danger" aria-label={`Remove light: ${light.name || "Unnamed light"}`}
            onClick={() => {
              const at = booth.doc.studio.lights.findIndex((l) => l.id === light.id);
              const copy = structuredClone(light);
              edit(removeLight(light.id));
              ui.toast(`Removed ${light.name || "the light"}.`, () => {
                edit((d) => { if (!d.studio.lights.some((l) => l.id === copy.id)) d.studio.lights.splice(at, 0, copy); });
              }, { anchor: [`[data-light="${copy.id}"] .disclosure-toggle`, ".lights-add", `[data-section="lights"] .disclosure-toggle`], take: true });
            }}>
            <Icon name="remove" />Remove light
          </button>
        </div>
      </Scope>
    </Disclosure>
  );
}

function LightColorControls({ light, onColor }: { light: StudioLight; onColor: (c: LightColor) => void }) {
  const { color } = light;
  return (
    <>
      <Segmented label="Colour by" value={color.kind} options={COLOR_KINDS}
        onChange={(kind) => { onColor(colorKindChange(light, kind)); }} />
      {color.kind === "kelvin" ? (
        <Slider label="Temperature" unit="K" mapping={KELVIN} value={color.kelvin} track={KELVIN_TRACK}
          hint="Colour temperature. Warm is low, daylight is about 5600 K."
          onChange={(v) => { onColor({ kind: "kelvin", kelvin: kelvin(v) }); }} />
      ) : (
        <ColorField label="Colour" value={linearToHex(color.rgb)}
          hint="Only the tint counts. Brightness comes from the power."
          onChange={(hex) => {
            const rgb = hexToLinear(hex);
            if (rgb !== null) onColor({ kind: "rgb", rgb });
          }} />
      )}
    </>
  );
}

/** A softbox's power, typed straight into its row: the one number people change most. */
function PowerField({ light, onChange, onFeedback, describedBy }: {
  light: Extract<StudioLight, { kind: "area" }>; onChange: (w: number) => void; onFeedback: SetFeedback; describedBy?: string;
}) {
  return (
    <NumberField name={`${light.name || "Unnamed light"}: power in watts`} value={light.powerW} mapping={POWER} unit="W"
      className="light-power" onChange={onChange} onFeedback={onFeedback} describedBy={describedBy} />
  );
}

