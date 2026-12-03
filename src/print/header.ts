/**
 * What a G-code says about itself: Bambu / Orca's `; key = value` header block,
 * PrusaSlicer's block of the same form at the end of the file, Cura's
 * `;Layer height:` line. This is the boundary where a file's text becomes
 * typed settings.
 */
import { DEFAULT_SLICE, mm } from "../document";
import type { BedType } from "../document";
import { H0 } from "./calibration";
import { bedFromOrca, settingsFromOrca } from "./orca";
import type { FileSettings } from "./orca";

export interface GcodeHeader extends FileSettings {
  layerHeightMm: number;
  filamentName: string | null;
  bed: BedType | null;
}

/** The header block sits in the first couple of megabytes, PrusaSlicer's config block in the last few hundred kilobytes. */
const HEADER_CHARS = 2e6;
const TRAILER_CHARS = 5e5;

/** PrusaSlicer's names for the Orca keys settingsFromOrca reads. */
const PRUSA_KEYS: Readonly<Record<string, string>> = {
  wall_loops: "perimeters", top_shell_layers: "top_solid_layers",
  outer_wall_line_width: "external_perimeter_extrusion_width", inner_wall_line_width: "perimeter_extrusion_width",
};

export function readHeader(text: string): GcodeHeader {
  const head = text.length > HEADER_CHARS + TRAILER_CHARS ? `${text.slice(0, HEADER_CHARS)}\n${text.slice(-TRAILER_CHARS)}` : text;
  const find = (key: string): string | undefined => head.match(new RegExp(`^; ${key} = (.*?)\r?$`, "m"))?.[1].replace(/"/g, "");
  const get = (key: string): string | undefined => {
    const v = find(key) ?? (key in PRUSA_KEYS ? find(PRUSA_KEYS[key]) : undefined);
    if (key === "layer_height") return v ?? head.match(/^;Layer height: (\S+)/m)?.[1]; // Cura
    return key === "seam_position" && v === "rear" ? "back" : v;
  };
  const lh = Number(get("layer_height")), first = Number(get("initial_layer_print_height"));
  if (get("spiral_mode") === "1" || find("spiral_vase") === "1") throw new Error("spiral vase G-code is not supported");
  if (lh && first && Math.abs(lh - first) > 1e-6) throw new Error(`only even layers are modelled (this slice: ${lh} mm, first ${first} mm)`);
  const file = settingsFromOrca(get, DEFAULT_SLICE);
  const layerHeightMm = lh || H0;
  return {
    settings: { ...file.settings, layerHeight: mm(layerHeightMm) },
    unmodelled: file.unmodelled,
    layerHeightMm,
    filamentName: get("filament_settings_id") || null,
    bed: bedFromOrca(get("curr_bed_type")),
  };
}
