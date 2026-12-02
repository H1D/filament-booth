import { AgentPanel } from "./AgentPanel";
import { CameraPanel } from "./CameraPanel";
import { FilamentPanel } from "./FilamentPanel";
import { LightsPanel } from "./LightsPanel";
import { LookPanel } from "./LookPanel";
import { PhotoPanel } from "./OutputPanels";
import { SceneKeyContext, useScenes, useUi } from "./hooks";
import { PartPanel } from "./PartPanel";
import { PropsPanel } from "./PropsPanel";
import { SECTION_TITLES, type SectionId } from "./model";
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
  return (
    <aside className="rail" aria-label="Controls">
      <SkipLinks />
      <SceneKeyContext value={activeId}>
      <ScenesPanel />
      <Section id="look" open><LookPanel /></Section>
      <Section id="photo" open><PhotoPanel /></Section>
      <Section id="filament" open><FilamentPanel /></Section>
      <Section id="lights" open><LightsPanel /></Section>
      <Section id="camera"><CameraPanel /></Section>
      <Section id="world"><WorldPanel /></Section>
      <Section id="props"><PropsPanel /></Section>
      <Section id="part"><PartPanel /></Section>
      <Section id="setup"><SetupPanel /></Section>
      <Section id="agent" open={showAgent}><AgentPanel /></Section>
      </SceneKeyContext>
    </aside>
  );
}

/**
 * Skip links for the keyboard: hidden until Tab reaches them at the top of the
 * rail, then a row of section names. One opens its section and takes focus
 * there, instead of a Tab through every control on the way.
 */
function SkipLinks() {
  const jump = (id: SectionId) => {
    const toggle = document.querySelector<HTMLButtonElement>(`[data-section="${id}"] .disclosure-toggle`);
    if (toggle === null) return;
    if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
    toggle.focus();
    toggle.scrollIntoView({ block: "start" });
  };
  return (
    <nav className="skip-links" aria-label="Jump to a section">
      {(["look", "photo", "filament", "lights", "camera", "world", "props", "part", "setup", "agent"] as const).map((id) => (
        <button key={id} type="button" className="btn quiet" onClick={() => { jump(id); }}><span className="sr-only">Jump to </span>{SECTION_TITLES[id]}</button>
      ))}
    </nav>
  );
}
