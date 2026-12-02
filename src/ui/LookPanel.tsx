import { LOOK_IDS, type LookId, type Studio } from "../document";
import { applyLook } from "../edits";
import { LOOK_PRESETS } from "../presets";
import { hexToLinear, linearToHex } from "./color";
import { useRef, useState, type ReactNode } from "react";
import { ColorField, Scope, Segmented, type Option } from "./controls";
import { useDoc, useEdit, useHost, useLookModified, useScenes } from "./hooks";
import { Icon } from "./icons";
import { isSame, restoreOf } from "./model";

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
  const { activeId } = useScenes();
  const backdrop = linearToHex(doc.studio.backdrop.color);
  const lookBackdrop = doc.lookBase === null ? null : linearToHex(LOOK_PRESETS[doc.lookBase].studio.backdrop.color);
  // Custom stays picked only for the colour it was picked with, in its scene: a new look, scene, Reset
  // or Undo that changes the colour lets it go, and the row shows what the backdrop really is.
  const [custom, setCustom] = useState<{ scene: string; hex: string } | null>(null);
  const customOpen = custom !== null && custom.scene === activeId && custom.hex === backdrop;
  // Once it has let go it stays gone: coming back to the same colour later (Undo, a look and back) is the look's.
  if (custom !== null && !customOpen) setCustom(null);
  // A look's replacement note keeps its Undo while the arrow keys walk on through the looks, as long as
  // nothing else changed the studio in between.
  const lookToast = useRef<{ id: number; undo: ReturnType<typeof restoreOf>; was: string; after: unknown } | null>(null);
  /** Puts a look in, saying what it replaced when that was the person's own work, with Undo. */
  const putLook = (id: LookId, verb: "Switched to" | "Put back") => {
    const own = doc.lookBase === null;
    const prior = lookToast.current;
    const live = prior !== null && ui.state.get().toast?.id === prior.id && booth.doc.studio === prior.after;
    const undo = live ? prior.undo : restoreOf(booth.doc, ["studio", "lookBase"]);
    const what = own ? "own lights and backdrop" : `changed ${changedSince(doc.studio, LOOK_PRESETS[doc.lookBase ?? id].studio) || "lights and backdrop"}`;
    edit(applyLook(id));
    if (modified || own || live) {
      const was = live ? prior.was : what;
      ui.toast(`${verb === "Put back" ? `Put ${LOOK_PRESETS[id].label} back as it was` : `${verb} ${LOOK_PRESETS[id].label}`}. It replaced your ${was}.`, () => { edit(undo); });
      const t = ui.state.get().toast;
      lookToast.current = t === null ? null : { id: t.id, undo, was, after: booth.doc.studio };
    }
  };
  const plain = BACKDROPS.find((b) => b.value === backdrop)?.value ?? null;
  const picked = doc.output.transparentBackground ? TRANSPARENT
    : customOpen ? CUSTOM
      : backdrop === lookBackdrop ? LOOKS_OWN : plain ?? CUSTOM;
  const swatch = (hex: string | null, label: string, any = false): ReactNode => (
    <><span className="swatch" aria-hidden="true" style={hex === null ? undefined : { background: hex }}
      data-none={(hex === null && !any) || undefined} data-any={(hex === null && any) || undefined} />{label}</>
  );
  const options: Option<string>[] = [
    ...(lookBackdrop === null ? [] : [{ value: LOOKS_OWN, label: "Look's own", content: swatch(lookBackdrop, "Look's own") }]),
    ...BACKDROPS.map((b) => ({ value: b.value, label: b.label, content: swatch(b.value, b.label) })),
    { value: TRANSPARENT, label: "Transparent", content: swatch(null, "Transparent") },
    { value: CUSTOM, label: "Custom", content: swatch(picked === CUSTOM ? backdrop : null, "Custom", true) },
  ];
  const note = doc.lookBase === null ? "Your own setup, not one of the looks." : LOOK_NOTES[doc.lookBase];
  const changed = doc.lookBase === null ? "" : changedSince(doc.studio, LOOK_PRESETS[doc.lookBase].studio);
  const stays = doc.output.transparentBackground ? " The background stays transparent: Backdrop below changes that." : "";

  return (
    <>
      <Segmented label="Look" hideLabel value={doc.lookBase} options={LOOKS} marked={modified ? doc.lookBase : null}
        hint={`${note}${modified && changed !== "" ? ` You have changed its ${changed} since.` : ""}${stays}`}
        onChange={(id) => { putLook(id, "Switched to"); }} />
      {modified && doc.lookBase !== null ? (
        <button type="button" className="btn quiet reapply-look" onClick={() => { if (doc.lookBase !== null) putLook(doc.lookBase, "Put back"); }}>
          <Icon name="reset" />Reapply {LOOK_PRESETS[doc.lookBase].label}
        </button>
      ) : null}
      <Segmented label="Backdrop" value={picked} options={options}
        hint={picked === TRANSPARENT ? "No backdrop: the photo keeps the part and its shadow on a see-through background, for a cut-out."
          : picked === CUSTOM ? "Any colour for the paper behind the part."
            : "The paper behind and under the part."}
        onChange={(v) => {
          setCustom(v === CUSTOM ? { scene: activeId, hex: backdrop } : null);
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
              if (rgb === null) return;
              edit((d) => { d.studio.backdrop.color = rgb; });
              setCustom({ scene: activeId, hex: linearToHex(rgb) });
            }} />
        </Scope>
      ) : null}
    </>
  );
}

/** What was changed since the look, in words: "lights", "backdrop", "environment", or a list of them. */
function changedSince(now: Studio, look: Studio): string {
  const parts: string[] = [];
  if (!isSame(now.lights, look.lights)) parts.push("lights");
  if (!isSame(now.backdrop, look.backdrop)) parts.push("backdrop");
  if (!isSame(now.world, look.world) || !isSame(now.floorCards, look.floorCards)) parts.push("environment");
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
