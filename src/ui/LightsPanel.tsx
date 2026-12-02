import { useEffect, useId, useMemo, useRef, useState } from "react";
import { BOUNDS, deg, kelvin, m, watts, type LightColor, type LookId, type StudioLight } from "../document";
import { addLight, patchLight, removeLight, type LightPatch } from "../edits";
import { kelvinToRgb } from "../scene";
import { kelvinTrack, hexToLinear, linearToHex, nearestKelvin } from "./color";
import { ColorField, Scope, Segmented, Select, Slider, Switch, type Option } from "./controls";
import { clamp, linear, parseTyped } from "./mappings";
import { useDoc, useEdit, useHost } from "./hooks";
import { Icon } from "./icons";
import { lookLight } from "./model";
import { revealOnClick } from "./reveal";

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
    setFresh(booth.doc.studio.lights.find((l) => !before.has(l.id))?.id ?? null);
  };

  return (
    <>
      <ul className="lights" aria-label="Lights">
        {doc.studio.lights.map((light) => (
          <li key={light.id}>
            <LightRow light={light} base={doc.lookBase} startOpen={light.id === fresh} />
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn" aria-describedby={addHint} onClick={() => { add("area"); }}><Icon name="plus" />Add softbox</button>
        <button type="button" className="btn" aria-describedby={addHint} onClick={() => { add("scrim"); }}><Icon name="plus" />Add scrim</button>
      </div>
      <p className="hint" id={addHint}>A softbox is a bright panel aimed at the part. A scrim is a large diffuser that glows from top to bottom.</p>
    </>
  );
}

function colorKindChange(light: StudioLight, kind: LightColor["kind"]): LightColor {
  if (light.color.kind === kind) return light.color;
  return kind === "kelvin"
    ? { kind, kelvin: nearestKelvin(light.color.kind === "rgb" ? light.color.rgb : [1, 1, 1]) }
    : { kind, rgb: kelvinToRgb(light.color.kind === "kelvin" ? light.color.kelvin : 5600) };
}

function LightRow({ light, base, startOpen }: { light: StudioLight; base: LookId | null; startOpen: boolean }) {
  const edit = useEdit();
  const { booth, ui } = useHost();
  const reveal = useMemo(() => revealOnClick(), []);
  const ref = useRef<HTMLDetailsElement>(null);
  const baseline = lookLight(base, light.id, light.kind);
  const patch = (p: LightPatch) => { edit(patchLight(light.id, p)); };

  useEffect(() => {
    if (startOpen) ref.current?.scrollIntoView({ block: "nearest" });
  }, [startOpen]);

  // The baseline is the same kind of light, so a shared field reads the same on both.
  const was = <K extends keyof StudioLight>(key: K): StudioLight[K] | undefined => baseline?.[key];
  const summary = light.kind === "area" ? `${formatWatts(light.powerW)} W` : "scrim";

  return (
    <div className="light-wrap">
    <details className="light" ref={ref} open={startOpen} data-off={!light.on || undefined} data-light={light.id} {...reveal.details}>
      <summary {...reveal.summary}>
        <Icon name="chevron" />
        <span className="light-name">{light.name || "Unnamed light"}</span>
        <span className="light-meta">{!light.on ? "off" : light.kind === "area" ? "" : summary}</span>
      </summary>
      <Scope name={light.name || "Light"}>
        <div className="light-body">
          <div className="row">
            <label className="row-label" htmlFor={`name-${light.id}`}>Name</label>
            <input id={`name-${light.id}`} type="text" className="text" value={light.name} spellCheck={false} data-app-undo=""
              aria-label={`${light.name}: name`} onChange={(e) => { const name = e.target.value; booth.continuous(() => { patch({ name }); }); }} />
          </div>
          {light.kind === "area" ? (
            <Slider label="Power" unit="W" mapping={POWER} value={light.powerW}
              defaultValue={baseline?.kind === "area" ? baseline.powerW : undefined}
              hint="How bright the light is."
              onChange={(v) => { patch({ powerW: watts(v) }); }} />
          ) : null}
          <Slider label="Elevation" unit="°" mapping={ELEVATION} value={light.elevation} defaultValue={was("elevation")}
            hint="Angle above the floor. 90 is straight overhead."
            onChange={(v) => { patch({ elevation: deg(v) }); }} />
          <Slider label="Azimuth" unit="°" mapping={AZIMUTH} value={light.azimuth} defaultValue={was("azimuth")}
            hint="Angle around the part. 0 is beside the camera, 90 to its right."
            onChange={(v) => { patch({ azimuth: deg(v) }); }} />
          <Slider label="Distance" unit="m" mapping={DISTANCE} value={light.distance} defaultValue={was("distance")}
            hint="Closer is brighter and softer."
            onChange={(v) => { patch({ distance: m(v) }); }} />
          {light.kind === "area" ? null : (
            <>
              <Slider label="Top radiance" mapping={RADIANCE} value={light.topRadiance}
                defaultValue={baseline?.kind === "scrim" ? baseline.topRadiance : undefined}
                hint="Brightness at the top edge of the scrim."
                onChange={(v) => { patch({ topRadiance: v }); }} />
              <Slider label="Bottom radiance" mapping={RADIANCE} value={light.bottomRadiance}
                defaultValue={baseline?.kind === "scrim" ? baseline.bottomRadiance : undefined}
                hint="Brightness at the bottom edge of the scrim."
                onChange={(v) => { patch({ bottomRadiance: v }); }} />
            </>
          )}
          <Slider label="Width" unit="m" mapping={SIZE} value={light.width} defaultValue={was("width")}
            onChange={(v) => { patch({ width: m(v) }); }} />
          <Slider label="Height" unit="m" mapping={SIZE} value={light.height} defaultValue={was("height")}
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
            hint="Lights the part but not the backdrop. For rim strips that should not wash the sweep." />
          <button type="button" className="btn quiet danger" aria-label={`Remove ${light.name || "this light"}`}
            onClick={() => { edit(removeLight(light.id)); ui.toast(`Removed ${light.name || "the light"}.`); }}>
            <Icon name="remove" />Remove light
          </button>
        </div>
      </Scope>
    </details>
    <div className="light-quick">
      {light.kind === "area" ? <PowerField light={light} onChange={(w) => { patch({ powerW: watts(w) }); }} /> : null}
      <Scope name={light.name || "Light"}>
        <Switch label="On" bare checked={light.on} onChange={(on) => { patch({ on }); }} />
      </Scope>
    </div>
    </div>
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
function PowerField({ light, onChange }: { light: Extract<StudioLight, { kind: "area" }>; onChange: (w: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const n = parseTyped(draft);
    setDraft(null);
    if (Number.isFinite(n) && draft.trim() !== "") onChange(clamp(n, POWER.limits.min, POWER.limits.max));
  };
  return (
    <span className="num light-power">
      <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} data-app-undo=""
        data-editing={draft === null ? undefined : ""}
        aria-label={`${light.name || "Light"}: power in watts`} value={draft ?? formatWatts(light.powerW)}
        onFocus={(e) => { e.currentTarget.select(); }}
        onChange={(e) => { setDraft(e.target.value); }} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setDraft(null); }} />
      <span className="num-affix" aria-hidden="true">W</span>
    </span>
  );
}

const formatWatts = (w: number): string => (w >= 100 ? w.toFixed(0) : w.toFixed(1).replace(/\.0$/, ""));
