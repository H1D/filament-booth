import { LOOK_IDS, type LookId } from "../document";
import { applyLook } from "../edits";
import { LOOK_PRESETS } from "../presets";
import { hexToLinear, linearToHex } from "./color";
import { useState, type ReactNode } from "react";
import { ColorField, Scope, Segmented, type Option } from "./controls";
import { useDoc, useEdit, useHost, useLookModified } from "./hooks";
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

/** Backdrop colours a listing usually wants, after the look's own. */
const BACKDROPS = [
  { value: "#ffffff", label: "White" }, { value: "#808080", label: "Grey" }, { value: "#000000", label: "Black" },
] as const;
const LOOKS_OWN = "look";
const TRANSPARENT = "transparent";
const CUSTOM = "custom";

/**
 * The look of the photo: a lighting setup, and what is behind the part. Picking
 * a look replaces the lights, backdrop and world, so when they had been changed
 * by hand a toast says so and offers Undo. The backdrop row owns everything
 * about what is behind the part: the look's colour, a plain one, any colour
 * (Custom), or none at all (Transparent, for a cut-out).
 */
export function LookPanel() {
  const doc = useDoc();
  const { booth, ui } = useHost();
  const edit = useEdit();
  const modified = useLookModified();
  const backdrop = linearToHex(doc.studio.backdrop.color);
  const lookBackdrop = doc.lookBase === null ? null : linearToHex(LOOK_PRESETS[doc.lookBase].studio.backdrop.color);
  const [customOpen, setCustomOpen] = useState(false);
  const plain = BACKDROPS.find((b) => b.value === backdrop)?.value ?? null;
  const picked = doc.output.transparentBackground ? TRANSPARENT
    : customOpen ? CUSTOM
      : backdrop === lookBackdrop ? LOOKS_OWN : plain ?? CUSTOM;
  const swatch = (hex: string | null, label: string): ReactNode => (
    <><span className="swatch" aria-hidden="true" style={hex === null ? undefined : { background: hex }} data-none={hex === null || undefined} />{label}</>
  );
  const options: Option<string>[] = [
    ...(lookBackdrop === null ? [] : [{ value: LOOKS_OWN, label: "Look's own", content: swatch(lookBackdrop, "Look's own") }]),
    ...BACKDROPS.map((b) => ({ value: b.value, label: b.label, content: swatch(b.value, b.label) })),
    { value: TRANSPARENT, label: "Transparent", content: swatch(null, "Transparent") },
    { value: CUSTOM, label: "Custom", content: swatch(picked === CUSTOM ? backdrop : null, "Custom") },
  ];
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
      <Segmented label="Backdrop" value={picked} options={options}
        hint={picked === TRANSPARENT ? "No backdrop: the photo keeps the part and its shadow on a see-through background, for a cut-out."
          : picked === CUSTOM ? "Any colour for the paper behind the part."
            : "The paper behind and under the part."}
        onChange={(v) => {
          setCustomOpen(v === CUSTOM);
          if (v === CUSTOM) { edit((d) => { d.output.transparentBackground = false; }); return; }
          if (v === TRANSPARENT) { edit((d) => { d.output.transparentBackground = true; }); return; }
          const rgb = hexToLinear(v === LOOKS_OWN ? lookBackdrop ?? backdrop : v);
          if (rgb !== null) edit((d) => { d.studio.backdrop.color = rgb; d.output.transparentBackground = false; });
        }} />
      {picked === CUSTOM ? (
        <Scope name="Backdrop">
          <ColorField label="Colour" value={backdrop}
            onChange={(hex) => {
              const rgb = hexToLinear(hex);
              if (rgb !== null) edit((d) => { d.studio.backdrop.color = rgb; });
            }} />
        </Scope>
      ) : null}
    </>
  );
}
