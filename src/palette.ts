import { DEFAULT_GLOSS, type FilamentChoice, type FilamentFinish, type FilamentPresetId } from "./document";
import { FILAMENT_PRESETS } from "./presets";
import type { FilamentSlot, LoadedPrint } from "./print";

const FALLBACK = ["#138f88", "#eb663b", "#4666d7", "#e7b425", "#af4ea3", "#94c749", "#f0eade", "#303039"];

function finishFor(slot: FilamentSlot, index: number): FilamentFinish {
  const name = `${slot.type ?? ""} ${slot.name ?? ""}`.toLowerCase();
  const presetId: FilamentPresetId = name.includes("silk") ? "pla-silk"
    : name.includes("matte") ? "pla-matte" : name.includes("pet") ? "petg-basic" : "pla-basic";
  const recipe = { ...FILAMENT_PRESETS[presetId].recipe, colorHex: slot.colorHex ?? FALLBACK[index] };
  return { presetId, recipe, gloss: DEFAULT_GLOSS };
}

export function paletteSource(print: LoadedPrint | null): string | null {
  if (!print?.sliced.palette || print.source.kind === "bin") return null;
  return print.paletteKey ?? print.source.fileHash;
}

export function printPalette(f: FilamentChoice, print: LoadedPrint | null) {
  const source = paletteSource(print);
  if (source === null || !print?.sliced.palette) return null;
  const overrides = f.palette?.source === source ? f.palette.slots : [];
  return {
    source,
    slots: print.sliced.palette.map((slot, i) => {
      const original = finishFor(slot, i);
      const finish = overrides.find((o) => o.tool === slot.tool) ?? original;
      return { ...slot, original, finish };
    }),
  };
}
