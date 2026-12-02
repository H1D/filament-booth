import { BOUNDS, deg, type Studio } from "../document";
import { Group, Scope, Slider, Switch } from "./controls";
import { linear } from "./mappings";
import { useDoc, useEdit } from "./hooks";
import { lookStudio } from "./model";

const ROUGHNESS = linear(BOUNDS.backdropRoughness);
const TEXTURE = linear(BOUNDS.backdropTexture);
const STRENGTH = linear(BOUNDS.worldStrength);
const ROTATION = linear(BOUNDS.worldRotationDeg);
const RADIANCE = linear(BOUNDS.radiance);
const AZIMUTH = linear(BOUNDS.azimuth);

/** What switching floor cards on starts from: the gradient look's ring. */
const FLOOR_CARDS_ON: NonNullable<Studio["floorCards"]> = { keySide: 3.5, farSide: 0.05, azimuth: deg(-90) };

export function WorldPanel() {
  const doc = useDoc();
  const edit = useEdit();
  const { backdrop, world, floorCards } = doc.studio;
  const look = lookStudio(doc.lookBase);
  const setStudio = (change: (s: Studio) => void) => { edit((d) => { change(d.studio); }); };
  const cards = look?.floorCards ?? null;

  return (
    <>
      <Scope name="Backdrop">
        <Group title="Backdrop paper">
          <p className="hint">Its colour is picked under Look.</p>
          <Slider label="Roughness" mapping={ROUGHNESS} value={backdrop.roughness} defaultValue={look?.backdrop.roughness}
            hint="0 is a glossy sheet that mirrors the part, 1 is matte paper."
            onChange={(v) => { setStudio((s) => { s.backdrop.roughness = v; }); }} />
          <Slider label="Texture" mapping={TEXTURE} value={backdrop.texture} defaultValue={look?.backdrop.texture}
            hint="Paper grain and faint tone changes on the backdrop paper."
            onChange={(v) => { setStudio((s) => { s.backdrop.texture = v; }); }} />
        </Group>
      </Scope>

      <Group title="Environment">
        <Slider label="Surroundings" mapping={STRENGTH} value={world.strength} defaultValue={look?.world.strength}
          hint="How bright the soft light is from a photo of a real studio all around. Dark looks keep it near zero."
          onChange={(v) => { setStudio((s) => { s.world.strength = v; }); }} />
        <Slider label="Surroundings turn" unit="°" mapping={ROTATION} value={world.rotationDeg} defaultValue={look?.world.rotationDeg}
          hint="Turns that studio around, moving its reflections on glossy parts."
          onChange={(v) => { setStudio((s) => { s.world.rotationDeg = deg(v); }); }} />
      </Group>

      <Group title="Floor cards">
        <Switch label="Floor cards" checked={floorCards !== null}
          hint="A ring of white cards on the table that glossy parts reflect. The camera never sees them."
          onChange={(on) => { setStudio((s) => { s.floorCards = on ? { ...FLOOR_CARDS_ON } : null; }); }} />
        {floorCards === null ? null : (
          <>
            <Slider label="Key side" mapping={RADIANCE} value={floorCards.keySide} defaultValue={cards?.keySide}
              hint="Brightness of the ring on the main light's side."
              onChange={(v) => { setStudio((s) => { if (s.floorCards) s.floorCards.keySide = v; }); }} />
            <Slider label="Far side" mapping={RADIANCE} value={floorCards.farSide} defaultValue={cards?.farSide}
              hint="Brightness of the ring opposite the key light."
              onChange={(v) => { setStudio((s) => { if (s.floorCards) s.floorCards.farSide = v; }); }} />
            <Slider label="Bright side angle" unit="°" mapping={AZIMUTH} value={floorCards.azimuth} defaultValue={cards?.azimuth}
              hint="Where around the part the bright side of the ring is."
              onChange={(v) => { setStudio((s) => { if (s.floorCards) s.floorCards.azimuth = deg(v); }); }} />
          </>
        )}
      </Group>
    </>
  );
}
