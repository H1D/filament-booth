import { PAINT_MAX_STATE, paintCodeMaxState } from "@muon3d/slicer-engine-protocol";
import type { FacetPaint } from "@muon3d/slicer-engine-protocol";
import type { FilamentSlot } from "../print";
import { filamentColour } from "./header";

export interface PartAssignments {
  slot: number;
  parts: Map<string, number[]>;
}

export function attrsOf(s: string): Map<string, string> {
  return new Map([...s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
}

function values(raw: unknown): (string | null)[] {
  return Array.isArray(raw) ? raw.slice(0, PAINT_MAX_STATE.filaments).map((v) => typeof v === "string" && v ? v : null) : [];
}

export function projectPalette(settings?: string, count?: number): FilamentSlot[] {
  let parsed: Record<string, unknown> | undefined;
  if (settings) {
    try { parsed = JSON.parse(settings); }
    catch { parsed = undefined; }
  }
  const colours = values(parsed?.filament_colour);
  const names = values(parsed?.filament_settings_id);
  const types = values(parsed?.filament_type);
  const length = count ?? Math.max(colours.length, names.length, types.length);
  return Array.from({ length }, (_, tool) => ({
    tool, colorHex: filamentColour(colours[tool]), name: names[tool] ?? null, type: types[tool] ?? null,
  }));
}

export function applyPlatePalette(palette: FilamentSlot[], xml: string, plate: number): void {
  for (const [, body] of xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/g)) {
    const index = [...body.matchAll(/<metadata\b([^>]*)>/g)].map(([, tag]) => attrsOf(tag)).find((m) => m.get("key") === "index");
    if (Number(index?.get("value") ?? 1) !== plate) continue;
    for (const [, tag] of body.matchAll(/<filament\b([^>]*)>/g)) {
      const attrs = attrsOf(tag), tool = Number(attrs.get("id")) - 1;
      if (!Number.isInteger(tool) || tool < 0 || tool >= PAINT_MAX_STATE.filaments) continue;
      const slot = palette[tool];
      const colorHex = filamentColour(attrs.get("color")) ?? slot?.colorHex ?? null;
      palette[tool] = { tool, colorHex, name: slot?.name ?? null, type: attrs.get("type") || slot?.type || null };
    }
  }
}

function slotOf(xml: string, inherited: number): number {
  for (const [, tag] of xml.matchAll(/<metadata\b([^>]*)>/g)) {
    const attrs = attrsOf(tag);
    if (attrs.get("key") !== "extruder") continue;
    const slot = Number(attrs.get("value"));
    if (!Number.isInteger(slot) || slot < 0 || slot > PAINT_MAX_STATE.filaments) throw new Error("invalid .3mf filament assignment");
    return slot || inherited;
  }
  return inherited;
}

export function assignmentsFromXml(xml: string): Map<string, PartAssignments> {
  const assignments = new Map<string, PartAssignments>();
  for (const [, head, body] of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
    const parts = new Map<string, number[]>();
    const slot = slotOf(body.split(/<part\b/, 1)[0], 1);
    for (const [, part, settings] of body.matchAll(/<part\b([^>]*)>([\s\S]*?)<\/part>/g)) {
      const attrs = attrsOf(part);
      const printable = (attrs.get("subtype") ?? "normal_part") === "normal_part";
      const id = attrs.get("id") ?? "";
      const slots = parts.get(id) ?? [];
      slots.push(printable ? slotOf(settings, slot) : 0);
      parts.set(id, slots);
    }
    assignments.set(attrsOf(head).get("id") ?? "", { slot, parts });
  }
  return assignments;
}

// Orca writes one part per component, in order, even when several share a mesh ID.
// Each build item walks the same part list from the beginning.
export function slotsForInstance(assignment: PartAssignments): (id: string) => number {
  const seen = new Map<string, number>();
  return (id) => {
    const slots = assignment.parts.get(id);
    if (!slots) return assignment.slot;
    if (slots.length === 1) return slots[0];
    const index = seen.get(id) ?? 0;
    seen.set(id, index + 1);
    return slots[index] ?? assignment.slot;
  };
}

function slotCode(slot: number): string {
  if (slot < 3) return String(slot * 4);
  return slot < 18 ? (slot - 3).toString(16).toUpperCase() + "C" : (slot - 18).toString(16).toUpperCase() + "FC";
}

// Orca reads the tree right to left. A zero leaf inherits the part's filament.
// The zero in e.g. 0C is part of the encoding for filament 3, not a leaf.
function inheritSlot(code: string, slot: number): string {
  if (slot === 1 || !code.includes("0")) return code;
  let end = code.length, out = "";
  for (let i = end - 1; i >= 0; i--) {
    if (code[i] === "C") i -= code[i - 1] === "F" ? 2 : 1;
    else if (code[i] === "0") {
      out = slotCode(slot) + code.slice(i + 1, end) + out;
      end = i;
    }
  }
  return code.slice(0, end) + out;
}

export interface ProjectPaint {
  filaments: FacetPaint;
  palette: FilamentSlot[];
}

// Objects sent separately to the engine each drop to the bed. Keep one mesh
// and paint each part in place so e.g. raised text stays on its base.
export class ProjectPainter {
  private triangles: number[] = [];
  private ends: number[] = [];
  private codes = "";
  private slots = 1;

  add(triangle: number, slot: number, paint: string | undefined, mirrored: boolean): void {
    if (!paint && slot === 1) return;
    let code: string;
    if (paint) {
      const max = paintCodeMaxState(paint);
      if (max < 0 || max > PAINT_MAX_STATE.filaments) throw new Error("invalid .3mf filament paint");
      if (mirrored && (parseInt(paint.at(-1)!, 16) & 3)) {
        throw new Error("mirrored split-triangle paint needs a sliced plate. Export .gcode.3mf from your slicer");
      }
      this.slots = Math.max(this.slots, max);
      code = inheritSlot(paint, slot);
    } else code = slotCode(slot);
    this.slots = Math.max(this.slots, slot);
    this.triangles.push(triangle);
    this.codes += code;
    this.ends.push(this.codes.length);
  }

  finish(settings: string | undefined): ProjectPaint | undefined {
    if (this.slots === 1) return undefined;
    const filaments = { triangles: Uint32Array.from(this.triangles), codes: this.codes, ends: Uint32Array.from(this.ends) };
    return { filaments, palette: projectPalette(settings, this.slots) };
  }
}
