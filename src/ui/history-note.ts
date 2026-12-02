import type { Booth } from "../booth";
import type { BoothDocument } from "../document";
import type { Ui } from "./store";

/** The section a part of the document lives in, by its name in the rail. */
function placeOf(before: Readonly<BoothDocument>, after: Readonly<BoothDocument>): string[] {
  const places = new Set<string>();
  if (before.slicing !== after.slicing) places.add("Part and slicing");
  if (before.filament !== after.filament) places.add("Filament");
  if (before.lookBase !== after.lookBase || before.studio.lights !== after.studio.lights) places.add("Look and lights");
  if (before.studio.backdrop !== after.studio.backdrop || before.studio.world !== after.studio.world || before.studio.floorCards !== after.studio.floorCards) {
    places.add("Backdrop and environment");
  }
  if (before.camera !== after.camera || before.pose !== after.pose) places.add("Camera and pose");
  if (before.output !== after.output) places.add("Photo settings");
  if (before.props !== after.props) places.add("Props");
  return [...places];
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
  const places = booth.scenes !== scenes ? ["Scenes", ...placeOf(doc, booth.doc)] : placeOf(doc, booth.doc);
  const verb = way === "undo" ? "Undid" : "Redid";
  ui.toast(places.length === 0 ? `${verb} a change.` : `${verb} a change to ${places.join(" and ")}.`);
}
