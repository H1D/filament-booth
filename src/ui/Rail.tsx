import { AgentPanel } from "./AgentPanel";
import { CameraPanel } from "./CameraPanel";
import { FilamentPanel } from "./FilamentPanel";
import { LightsPanel } from "./LightsPanel";
import { LookPanel } from "./LookPanel";
import { PhotoPanel } from "./OutputPanels";
import { useUi } from "./hooks";
import { PartPanel } from "./PartPanel";
import { PropsPanel } from "./PropsPanel";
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
  return (
    <aside className="rail" aria-label="Controls">
      <ScenesPanel />
      <Section id="look" open><LookPanel /></Section>
      <Section id="photo" open><PhotoPanel /></Section>
      <Section id="filament" open><FilamentPanel /></Section>
      <Section id="lights"><LightsPanel /></Section>
      <Section id="camera"><CameraPanel /></Section>
      <Section id="world"><WorldPanel /></Section>
      <Section id="props"><PropsPanel /></Section>
      <Section id="part"><PartPanel /></Section>
      <Section id="setup"><SetupPanel /></Section>
      <Section id="agent" open={showAgent}><AgentPanel /></Section>
    </aside>
  );
}
