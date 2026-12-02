import { LOOK_IDS, type LookId } from "../document";
import { applyLook } from "../edits";
import { LOOK_PRESETS } from "../presets";
import { hexToLinear, linearToHex } from "./color";
import { Segmented, type Option } from "./controls";
import { useDoc, useEdit, useHost, useLookModified } from "./hooks";
import { LightsPanel } from "./LightsPanel";
import { restoreOf } from "./model";

const LOOKS: Option<LookId>[] = LOOK_IDS.map((id) => ({ value: id, label: LOOK_PRESETS[id].label }));

/** What each look is for, in a line, so it can be chosen without trying them all. */
const LOOK_NOTES: Record<LookId, string> = {
  studio: "Soft, even light from above and the sides. A safe start for any listing.",
  dark: "A dark backdrop with one strong light. Moody; the preview shows it brighter than the photo.",
  gradient: "A backdrop that fades from light to dark behind the part.",
  rim: "Light from behind outlines the part's edges. The preview shows it brighter than the photo.",
  raking: "Low light across the surface brings out every layer line. The preview shows it brighter than the photo.",
};

/** Backdrop colours a listing usually wants, after the look's own. Any other colour is picked under Background. */
const BACKGROUNDS = [
  { value: "#ffffff", label: "White" }, { value: "#808080", label: "Grey" }, { value: "#000000", label: "Black" },
] as const satisfies readonly Option<string>[];
const LOOKS_OWN = "look";

/**
 * The look of the photo: a lighting setup and the colour behind the part.
 * Picking a look replaces the lights, backdrop and world, so when they had
 * been changed by hand a toast says so and offers Undo.
 */
export function LookPanel() {
  const doc = useDoc();
  const { booth, ui } = useHost();
  const edit = useEdit();
  const modified = useLookModified();
  const backdrop = linearToHex(doc.studio.backdrop.color);
  const lookBackdrop = doc.lookBase === null ? null : linearToHex(LOOK_PRESETS[doc.lookBase].studio.backdrop.color);
  const options: Option<string>[] = lookBackdrop === null ? [...BACKGROUNDS] : [{ value: LOOKS_OWN, label: "The look's" }, ...BACKGROUNDS];
  const background = backdrop === lookBackdrop ? LOOKS_OWN : BACKGROUNDS.find((b) => b.value === backdrop)?.value ?? null;
  const note = doc.lookBase === null ? "Your own setup, not one of the looks." : LOOK_NOTES[doc.lookBase];

  return (
    <>
      <Segmented label="Look" hideLabel value={doc.lookBase} options={LOOKS} marked={modified ? doc.lookBase : null}
        hint={modified ? `${note} You have changed its lights or backdrop since.` : note}
        onChange={(id) => {
          const undo = restoreOf(booth.doc, ["studio", "lookBase"]);
          const custom = doc.lookBase === null;
          edit(applyLook(id));
          if (modified || custom) ui.toast(`Switched to ${LOOK_PRESETS[id].label}. It replaced your ${custom ? "own" : "changed"} lights and backdrop.`, () => { edit(undo); });
        }} />
      <Segmented label="Backdrop" value={background} options={options}
        hint={doc.output.transparentBackground
          ? "Transparent background is on (Photo settings), so the photo leaves this out."
          : background === null ? `Your own colour, ${backdrop}. Pick any colour under Backdrop and environment.` : "The paper behind and under the part."}
        onChange={(v) => {
          const rgb = hexToLinear(v === LOOKS_OWN ? lookBackdrop ?? backdrop : v);
          if (rgb !== null) edit((d) => { d.studio.backdrop.color = rgb; });
        }} />
      <h3 className="subhead">Lights</h3>
      <LightsPanel />
    </>
  );
}
