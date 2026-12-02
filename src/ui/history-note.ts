import type { Booth } from "../booth";
import type { BoothDocument } from "../document";
import { isSame } from "./model";
import type { Ui } from "./store";

/** The sections a change touched, by their names in the rail, compared by value so one light's change names only Lights. */
function placesOf(before: Readonly<BoothDocument>, after: Readonly<BoothDocument>): string[] {
  const places: string[] = [];
  const add = (changed: boolean, name: string) => { if (changed) places.push(name); };
  const a = before.studio, b = after.studio;
  add(before.lookBase !== after.lookBase || !isSame(a.backdrop.color, b.backdrop.color) || before.output.transparentBackground !== after.output.transparentBackground, "Look");
  add(!isSame({ ...before.output, transparentBackground: false }, { ...after.output, transparentBackground: false }), "Photo settings");
  add(!isSame(before.filament, after.filament), "Filament");
  add(!isSame(a.lights, b.lights), "Lights");
  add(!isSame(before.camera, after.camera) || !isSame(before.pose, after.pose), "Camera and lens");
  add(a.backdrop.roughness !== b.backdrop.roughness || a.backdrop.texture !== b.backdrop.texture || !isSame(a.world, b.world) || !isSame(a.floorCards, b.floorCards), "Backdrop paper and environment");
  add(!isSame(before.props, after.props), "Props");
  add(!isSame(before.slicing, after.slicing), "Part and slicing");
  return places;
}

/** "Lights", "Lights; Look", or "several sections" for a change as wide as Reset everything. */
function list(places: readonly string[]): string {
  if (places.length > 2) return "several sections";
  return places.join("; ");
}

/**
 * Undo or Redo, and a short note of where the change was, so a change in a
 * closed section is not invisible: "Undid a change to Photo settings."
 */
export function stepHistory(booth: Booth, ui: Ui, way: "undo" | "redo"): void {
  if (way === "undo" ? !booth.canUndo : !booth.canRedo) return;
  const doc = booth.doc;
  const scenes = booth.scenes;
  if (way === "undo") booth.undo(); else booth.redo();
  const places = booth.scenes !== scenes ? ["Scenes", ...placesOf(doc, booth.doc)] : placesOf(doc, booth.doc);
  const verb = way === "undo" ? "Undid" : "Redid";
  ui.toast(places.length === 0 ? `${verb} a change.` : `${verb} a change in ${list(places)}.`);
}
