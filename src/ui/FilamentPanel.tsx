import { use, useState } from "react";
import {
  BED_TYPES, BOUNDS, DEFAULT_GLOSS, DEFAULT_IMPERFECTIONS, FILAMENT_PRESET_IDS, OVERLAYS,
  type FeatureCode, type FilamentChoice, type FilamentFinish, type FilamentRecipe,
} from "../document";
import { editFinish } from "../edits";
import { paletteSource, printPalette } from "../palette";
import { FILAMENT_PRESETS } from "../presets";
import { ColorField, Fold, Group, Scope, Segmented, Select, Slider, type Option } from "./controls";
import { linear } from "./mappings";
import { SceneKeyContext, useDoc, useEdit, useHost, usePrint } from "./hooks";
import { isSame, loadedPrint, titleCase } from "./model";

const GLOSS = linear(BOUNDS.gloss);
const IOR = linear(BOUNDS.ior);
const ANISOTROPY = linear(BOUNDS.anisotropy);
const SUBSURFACE = linear(BOUNDS.subsurface);
const ROUGHNESS = linear(BOUNDS.roughness);
const VARY = linear(BOUNDS.vary);
const IMPERFECTION = linear(BOUNDS.imperfection);
const COOLING_TAU = linear(BOUNDS.coolingTauS);
const FAN = linear(BOUNDS.fanCooling);

const PRESETS: Option<(typeof FILAMENT_PRESET_IDS)[number]>[] = FILAMENT_PRESET_IDS.map((id) => {
  const { label, calibrated } = FILAMENT_PRESETS[id];
  return { value: id, label: calibrated ? label : `${label} (estimate)` };
});
const BEDS: Option<FilamentChoice["bed"]>[] = [
  { value: "auto", label: "Auto, from the file" },
  ...BED_TYPES.map((value) => ({ value, label: value === "textured-pei" ? "Textured PEI" : "Smooth" })),
];
const OVERLAY_OPTIONS: Option<FilamentChoice["imperfections"]["overlay"]>[] = OVERLAYS.map((value) => ({ value, label: titleCase(value) }));

const FEATURES: readonly { code: FeatureCode; label: string; hint: string }[] = [
  { code: 0, label: "Walls", hint: "The sides of the print." },
  { code: 1, label: "Top surface", hint: "The topmost solid layers." },
  { code: 2, label: "Bridges", hint: "Lines printed across gaps in mid-air." },
  { code: 3, label: "Bottom", hint: "Downward faces above the bed." },
];

export function FilamentPanel() {
  const { filament } = useDoc();
  const palette = printPalette(filament, loadedPrint(usePrint()));
  const [tool, selectTool] = useState<number>();
  const active = palette?.slots.find((slot) => slot.tool === tool) ?? palette?.slots[0];
  const target = active && palette ? { ...active, source: palette.source } : null;
  const scene = use(SceneKeyContext);
  const fieldKey = active && palette ? `${scene}/${palette.source}/${active.tool}` : scene;
  const f = active?.finish ?? filament;
  const { booth, ui } = useHost();
  const edit = useEdit();
  const preset = f.presetId === null ? null : FILAMENT_PRESETS[f.presetId].recipe;
  const setFinish = (change: (x: FilamentFinish) => void) => { edit(editFinish(target, change)); };
  const setRecipe = (change: (r: FilamentRecipe) => void) => { setFinish((x) => { change(x.recipe); }); };
  const setFilament = (change: (x: FilamentChoice) => void) => { edit((d) => { change(d.filament); }); };
  const setImperfection = (change: (x: FilamentChoice["imperfections"]) => void) => { edit((d) => { change(d.filament.imperfections); }); };

  return (
    <SceneKeyContext value={fieldKey}><Scope name="Filament">
      {palette && active && (
        <Segmented label="Filament slot" value={String(active.tool)}
          hint="Pick a slot to edit its colour, material and gloss. The bed and print imperfections apply to every slot."
          options={palette.slots.map(({ tool, finish, name }) => ({
            value: String(tool), label: String(tool + 1),
            content: <><span className="swatch" style={{ backgroundColor: finish.recipe.colorHex }} title={name ?? undefined} />{tool + 1}</>,
          }))}
          onChange={(v) => { selectTool(Number(v)); }} />
      )}
      <Select label="Material" value={f.presetId ?? ""} options={PRESETS}
        hint={f.presetId !== null && !FILAMENT_PRESETS[f.presetId].calibrated
          ? "The finish of a real filament; a colour or gloss you set stays. This one is an estimate, not yet matched to a photo."
          : "The finish of a real filament, and its colour unless you set your own. A gloss you set stays."}
        onChange={(id) => {
          const old = f.presetId === null ? null : FILAMENT_PRESETS[f.presetId].recipe;
          const keepColour = active !== undefined || old === null || f.recipe.colorHex !== old.colorHex;
          const tuned = old === null || !isSame({ ...f.recipe, colorHex: "" }, { ...old, colorHex: "" });
          setFinish((x) => {
            x.presetId = id;
            x.recipe = structuredClone(FILAMENT_PRESETS[id].recipe);
            if (keepColour) x.recipe.colorHex = f.recipe.colorHex;
          });
          if (tuned) ui.toast(`Switched to ${FILAMENT_PRESETS[id].label}. It replaced your Advanced material settings.`, () => {
            if (paletteSource(loadedPrint(booth.print)) !== (palette?.source ?? null)) return;
            setFinish((x) => {
              x.presetId = f.presetId;
              x.recipe = { ...f.recipe, colorHex: x.recipe.colorHex };
            });
          });
        }} />
      <ColorField label="Colour" value={f.recipe.colorHex}
        hint={active?.colorHex === null ? "The file has no colour for this slot. Pick one to replace the suggested colour." : undefined} onChange={(hex) => { setRecipe((r) => { r.colorHex = hex; }); }} />
      <Slider label="Gloss" mapping={GLOSS} value={f.gloss} defaultValue={DEFAULT_GLOSS}
        hint="Matte to shiny. The middle is the material as measured."
        onChange={(v) => { setFinish((x) => { x.gloss = v; }); }} />

      <Fold title="Advanced">
        <Group title="Surface">
          <Slider label="IOR" mapping={IOR} value={f.recipe.ior} defaultValue={preset?.ior}
            hint="Index of refraction: how strongly the plastic reflects. 1.46 to 1.57 covers common filaments."
            onChange={(v) => { setRecipe((r) => { r.ior = v; }); }} />
          <Slider label="Anisotropy" mapping={ANISOTROPY} value={f.recipe.anisotropy} defaultValue={preset?.anisotropy}
            hint="Stretches highlights along the print lines."
            onChange={(v) => { setRecipe((r) => { r.anisotropy = v; }); }} />
          <Slider label="Layer variation" mapping={VARY} value={f.recipe.vary} defaultValue={preset?.vary}
            hint="How much the sheen differs from layer to layer."
            onChange={(v) => { setRecipe((r) => { r.vary = v; }); }} />
          <Slider label="Subsurface" mapping={SUBSURFACE} value={f.recipe.subsurface} defaultValue={preset?.subsurface}
            hint="Light glowing through the plastic on pale or thin prints. Zero for opaque black."
            onChange={(v) => { setRecipe((r) => { r.subsurface = v; }); }} />
        </Group>

        <Scope name="Roughness">
          <Group title="Roughness by feature" hint="How blurred reflections are on each kind of surface. At 0 it looks like a mirror, at 1 like chalk.">
            {FEATURES.map(({ code, label, hint }) => (
              <Slider key={code} label={label} mapping={ROUGHNESS} value={f.recipe.roughness[code]} defaultValue={preset?.roughness[code]}
                hint={hint}
                onChange={(v) => { setRecipe((r) => { r.roughness[code] = v; }); }} />
            ))}
          </Group>
        </Scope>

        <Scope name="Plate">
          <Group title="Build plate">
            <Select label="Bed" value={filament.bed} options={BEDS}
              hint="The plate face of the print takes its texture from the bed."
              onChange={(bed) => { setFilament((x) => { x.bed = bed; }); }} />
            <Slider label="Roughness" mapping={ROUGHNESS} value={f.recipe.peiRough} defaultValue={preset?.peiRough}
              hint="How blurred reflections are on the face that touched the bed."
              onChange={(v) => { setRecipe((r) => { r.peiRough = v; }); }} />
            <Slider label="Far roughness" mapping={ROUGHNESS} value={f.recipe.peiFarRough} defaultValue={preset?.peiFarRough}
              hint="The same, seen at a grazing angle."
              onChange={(v) => { setRecipe((r) => { r.peiFarRough = v; }); }} />
          </Group>
        </Scope>

        <Scope name="Imperfections">
          <Group title="Print imperfections">
            <Slider label="Heat gloss" mapping={IMPERFECTION} value={filament.imperfections.heatGloss} defaultValue={DEFAULT_IMPERFECTIONS.heatGloss}
              hint="Layers that stayed warm while printing come out glossier."
              onChange={(v) => { setImperfection((x) => { x.heatGloss = v; }); }} />
            <Slider label="Soft lines" mapping={IMPERFECTION} value={filament.imperfections.softLines} defaultValue={DEFAULT_IMPERFECTIONS.softLines}
              hint="Layers that stayed warm get shallower grooves between lines."
              onChange={(v) => { setImperfection((x) => { x.softLines = v; }); }} />
            <Slider label="Speed gloss" mapping={IMPERFECTION} value={filament.imperfections.speedGloss} defaultValue={DEFAULT_IMPERFECTIONS.speedGloss}
              hint="Walls printed fast come out rougher."
              onChange={(v) => { setImperfection((x) => { x.speedGloss = v; }); }} />
            <Slider label="Cooling time" unit="s" mapping={COOLING_TAU} value={filament.imperfections.tauS} defaultValue={DEFAULT_IMPERFECTIONS.tauS}
              hint="How long a layer stays warm. Longer softens small layers more."
              onChange={(v) => { setImperfection((x) => { x.tauS = v; }); }} />
            <Slider label="Fan cooling" unit="x" mapping={FAN} value={filament.imperfections.fanCooling} defaultValue={DEFAULT_IMPERFECTIONS.fanCooling}
              hint="How hard the fan cooled the print. More keeps layers crisper."
              onChange={(v) => { setImperfection((x) => { x.fanCooling = v; }); }} />
            <Slider label="Surface wear" mapping={IMPERFECTION} value={filament.imperfections.surfaceWear} defaultValue={DEFAULT_IMPERFECTIONS.surfaceWear}
              hint="Handling smudges and fine scuffs that break up uniform gloss."
              onChange={(v) => { setImperfection((x) => { x.surfaceWear = v; }); }} />
            <Slider label="Micro-dust" mapping={IMPERFECTION} value={filament.imperfections.dust} defaultValue={DEFAULT_IMPERFECTIONS.dust}
              hint="Sparse matte dust specks settled mostly on upward-facing surfaces."
              onChange={(v) => { setImperfection((x) => { x.dust = v; }); }} />
            <Select label="Overlay" value={filament.imperfections.overlay} options={OVERLAY_OPTIONS}
              hint="Colours the preview by heat or speed, to see where the effects above land. Never in a photo."
              onChange={(overlay) => { setImperfection((x) => { x.overlay = overlay; }); }} />
          </Group>
        </Scope>
      </Fold>
    </Scope></SceneKeyContext>
  );
}
