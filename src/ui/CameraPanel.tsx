import { BOUNDS, deg, m } from "../document";
import { focusAt, setFocal } from "../edits";
import { FOCAL_PRESETS_MM } from "../presets";
import { F_STOPS, defaultFStopForPart, framePart } from "../scene";
import { Fold, Group, Note, Segmented, Slider, type Option } from "./controls";
import { ladder, linear } from "./mappings";
import { useDoc, useEdit, useHost, useScene, useUi } from "./hooks";
import { Icon } from "./icons";
import { DEFAULTS, keepFramed } from "./model";
import { PosePanel } from "./OutputPanels";
import { coarse } from "./stage-actions";

const FOCAL = linear(BOUNDS.focalMm);
const AZIMUTH = linear(BOUNDS.azimuth);
const ELEVATION = linear(BOUNDS.elevation);
const DISTANCE = linear(BOUNDS.cameraDistance);

const APERTURE = ladder(F_STOPS, BOUNDS.fStop);

/** What each lens is for, said on its chip: the number alone means nothing to someone new to cameras. */
const FOCAL_WORDS: Readonly<Record<number, string>> = { 24: "wide", 35: "wide", 50: "normal", 85: "portrait", 100: "long", 135: "long" };
const FOCALS: Option<string>[] = FOCAL_PRESETS_MM.map((mmValue) => ({ value: String(mmValue), label: `${mmValue} ${FOCAL_WORDS[mmValue] ?? ""}`.trim() }));

export function CameraPanel() {
  const doc = useDoc();
  const scene = useScene();
  const ui = useUi();
  const { ui: uiStore } = useHost();
  const edit = useEdit();
  const { camera: c, output } = doc;
  const mesh = scene.part?.mesh ?? null;
  const point = c.focusPartPoint;

  return (
    <>
      <Group title="Lens">
        <Segmented label="Focal length (mm)" value={FOCAL_PRESETS_MM.some((v) => v === c.focalMm) ? String(c.focalMm) : null} options={FOCALS}
          hint="Short lenses show more around the part, long ones flatten it. The framing is kept."
          onChange={(v) => { edit(keepFramed(mesh, setFocal(Number(v)))); }} />
        <Fold title="Any focal length">
          <Slider label="Focal length" unit="mm" mapping={FOCAL} value={c.focalMm} defaultValue={DEFAULTS.camera.focalMm}
            hint="Any lens between the ones above."
            onChange={(v) => { edit(keepFramed(mesh, setFocal(v))); }} />
        </Fold>
        <Slider label="Aperture" prefix="f/" mapping={APERTURE} value={c.fStop}
          defaultValue={mesh === null ? DEFAULTS.camera.fStop : defaultFStopForPart(mesh, c.focalMm, output.aspect)}
          hint="Lower numbers blur what is out of focus. The default keeps the part sharp."
          onChange={(v) => { edit((d) => { d.camera.fStop = v; }); }} />
      </Group>

      <Group title="Camera position">
        <Slider label="Angle around" unit="°" mapping={AZIMUTH} value={c.azimuth} defaultValue={DEFAULTS.camera.azimuth}
          hint="Where around the part the camera stands, as dragging the preview sideways. To show another side of the part itself, use Turn on the preview."
          onChange={(v) => { edit((d) => { d.camera.azimuth = deg(v); }); }} />
        <Slider label="Height angle" unit="°" mapping={ELEVATION} value={c.elevation} defaultValue={DEFAULTS.camera.elevation}
          hint="How high the camera looks down from: 0 is level with the floor, 90 straight down. Dragging the preview down raises it."
          onChange={(v) => { edit((d) => { d.camera.elevation = deg(v); }); }} />
        <Slider label="Distance" unit="m" mapping={DISTANCE} value={c.distance}
          defaultValue={mesh === null ? undefined : framePart(mesh, c, output.aspect).distance}
          hint="How far the camera stands, as scrolling or pinching the preview."
          onChange={(v) => { edit((d) => { d.camera.distance = m(v); }); }} />
        <button type="button" className="btn" disabled={mesh === null}
          onClick={() => { if (mesh !== null) edit((d) => { Object.assign(d.camera, framePart(mesh, d.camera, d.output.aspect)); }); }}>
          <Icon name="frame" />Frame the part
        </button>
      </Group>

      <Group title="Pose">
        <PosePanel />
      </Group>

      <Group title="Focus">
        <div className="actions">
          <button type="button" className="btn" aria-pressed={ui.focusTool} data-active={ui.focusTool || undefined} disabled={mesh === null}
            onClick={() => { uiStore.setFocusTool(!ui.focusTool); }}>
            <Icon name="focus" />Focus on part
          </button>
          <button type="button" className="btn" disabled={mesh === null}
            onClick={() => {
              if (mesh === null) return;
              const { min, max } = mesh.bboxM;
              edit(focusAt([m((min[0] + max[0]) / 2), m((min[1] + max[1]) / 2), m((min[2] + max[2]) / 2)]));
              uiStore.setFocusTool(false);
            }}>
            Focus on its middle
          </button>
          <button type="button" className="btn quiet" disabled={point === null}
            onClick={() => { edit(focusAt(null)); uiStore.setFocusTool(false); }}>
            <Icon name="close" />Clear focus
          </button>
        </div>
        <Note>
          {ui.focusTool
            ? (coarse() ? "Tap the part in the preview, or Cancel on it." : "Click the part in the preview. Escape cancels.")
            : point === null
              ? "Focused on the middle of the view."
              : `Focused on the part at x ${mmText(point[0])}, y ${mmText(point[1])}, z ${mmText(point[2])} mm.`}
        </Note>
      </Group>

    </>
  );
}

const mmText = (metres: number): string => (metres * 1000).toFixed(1);
