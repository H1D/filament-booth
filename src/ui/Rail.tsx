import { useRef, useState } from "react";
import { AgentPanel } from "./AgentPanel";
import { CameraPanel } from "./CameraPanel";
import { FilamentPanel } from "./FilamentPanel";
import { LightsPanel } from "./LightsPanel";
import { LookPanel } from "./LookPanel";
import { PhotoPanel } from "./OutputPanels";
import { SceneKeyContext, useHost, useScenes, useUi } from "./hooks";
import { PartPanel } from "./PartPanel";
import { PropsPanel } from "./PropsPanel";
import { SECTION_TITLES, type SectionId } from "./model";
import { PHOTO_KEYS_WORDS } from "./TopBar";
import { Section } from "./Section";
import { ScenesPanel } from "./ScenesPanel";
import { SetupPanel } from "./SetupPanel";
import { WorldPanel } from "./WorldPanel";

/**
 * The control rail, in the order a seller works: the look and background,
 * the photo's shape, quality and size, then the filament, then everything
 * finer. Those three start open because nearly every photo touches them.
 */
export function Rail() {
  const { showAgent } = useUi();
  const { activeId } = useScenes();
  // In OrcaSlicer the filament comes from the slice and the rest is optional, so only the look and the
  // filament start open; the setup file and the agent belong to the booth's own page.
  const inOrca = useHost().orca !== null;
  return (
    <aside className="rail" aria-label="Controls">
      <SkipLinks jumps={inOrca ? ORCA_JUMPS : JUMPS} />
      <SceneKeyContext value={activeId}>
      <ScenesPanel />
      <Section id="look" open><LookPanel /></Section>
      <Section id="photo" open={!inOrca}><PhotoPanel /></Section>
      <Section id="filament" open><FilamentPanel /></Section>
      <Section id="lights" open={!inOrca}><LightsPanel /></Section>
      <Section id="camera"><CameraPanel /></Section>
      <Section id="world"><WorldPanel /></Section>
      <Section id="props"><PropsPanel /></Section>
      <Section id="part"><PartPanel /></Section>
      {inOrca ? null : <Section id="setup"><SetupPanel /></Section>}
      {inOrca ? null : <Section id="agent" open={showAgent}><AgentPanel /></Section>}
      </SceneKeyContext>
    </aside>
  );
}

const JUMPS = ["look", "photo", "filament", "lights", "camera", "world", "props", "part", "setup", "agent"] as const satisfies readonly SectionId[];
const ORCA_JUMPS = JUMPS.filter((id) => id !== "setup" && id !== "agent");

/** The first control a person works in a section's body, or its header when the body has none. */
function firstControl(id: SectionId): HTMLElement | null {
  const section = document.querySelector(`[data-section="${id}"]`);
  const body = section?.querySelector<HTMLElement>(".section-body");
  const first = body?.querySelector<HTMLElement>("input:not([type=hidden]):not(:disabled), select:not(:disabled), button:not(:disabled):not(.help-button), summary, textarea") ?? null;
  // A row of choices is entered at the one chosen, as Tab enters it.
  const inBody = first instanceof HTMLInputElement && first.type === "radio"
    ? body?.querySelector<HTMLElement>(`input[type=radio][name="${CSS.escape(first.name)}"]:checked`) ?? first
    : first;
  return inBody !== null && inBody.checkVisibility() ? inBody : section?.querySelector<HTMLElement>(".disclosure-toggle") ?? null;
}

/**
 * Skip links for the keyboard: hidden until Tab reaches them at the top of the
 * rail, then a row of section names over the top of the rail. The row is one
 * Tab stop, as a toolbar: the arrow keys choose a section and Enter opens it
 * and puts focus on its first control, instead of a Tab through every control
 * on the way.
 */
function SkipLinks({ jumps }: { jumps: readonly SectionId[] }) {
  const [at, setAt] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const jump = (id: SectionId) => {
    const toggle = document.querySelector<HTMLButtonElement>(`[data-section="${id}"] .disclosure-toggle`);
    if (toggle === null) return;
    if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
    // The body renders open on the next frame; then its first control takes focus.
    requestAnimationFrame(() => {
      const to = firstControl(id) ?? toggle;
      to.focus();
      toggle.scrollIntoView({ block: "start" });
    });
  };
  const move = (to: number) => {
    const n = (to + jumps.length) % jumps.length;
    setAt(n);
    bar.current?.querySelectorAll<HTMLButtonElement>("button")[n]?.focus();
  };
  return (
    <div ref={bar} className="skip-links" role="toolbar" aria-label="Jump to a section" aria-describedby="skip-help"
      // Leaving the toolbar starts it over at Look next time.
      onBlur={(e) => { if (!bar.current?.contains(e.relatedTarget)) setAt(0); }}
      onKeyDown={(e) => {
        // Escape puts the toolbar away: focus goes on to the first control under it.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          bar.current?.parentElement?.querySelector<HTMLElement>(".scene-strip button, .scene-strip input")?.focus();
          return;
        }
        const next = e.key === "ArrowRight" || e.key === "ArrowDown" ? at + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? at - 1
          : e.key === "Home" ? 0 : e.key === "End" ? jumps.length - 1 : null;
        if (next === null) return;
        e.preventDefault();
        move(next);
      }}>
      {jumps.map((id, i) => (
        <button key={id} type="button" className="btn quiet" tabIndex={i === at ? 0 : -1}
          onFocus={() => { setAt(i); }} onClick={() => { jump(id); }}>
          <span className="sr-only">Jump to </span>{SECTION_TITLES[id]}
        </button>
      ))}
      <p className="skip-help" id="skip-help">Arrow keys choose a section, Enter goes there, Tab or Escape passes by. {PHOTO_KEYS_WORDS} takes a photo from anywhere.</p>
    </div>
  );
}
