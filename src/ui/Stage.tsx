import { useEffect, useRef } from "react";
import { deg } from "../document";
import { PhotoCard } from "./PhotoCard";
import { describeError, useEdit, useHost, usePrint, useScene, useUi } from "./hooks";
import { Icon } from "./icons";
import { sourceName, stageLabel } from "./model";
import { SAMPLE, TURN_STEP, turnedBy } from "./stage-actions";
import { ACCEPTED_FILES } from "./TopBar";

const TOAST_MS = 8000;
/**
 * The preview and everything laid over it. The canvas belongs to whoever
 * made it (the viewport, or a stand-in): this only gives it a place.
 */
export function Stage({ canvas }: { canvas: HTMLCanvasElement }) {
  const { booth, ui } = useHost();
  const print = usePrint();
  const scene = useScene();
  const state = useUi();
  const slot = useRef<HTMLDivElement>(null);

  const edit = useEdit();
  useEffect(() => {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Studio preview of the part. Drag to turn the view, scroll to zoom.");
    slot.current?.append(canvas);
    return () => { canvas.remove(); };
  }, [canvas]);

  const picker = useRef<HTMLInputElement>(null);
  const showError = print.status === "error" && state.dismissedPrint !== print;
  const loading = print.status === "loading" ? print : null;
  const missing = state.missingPart;
  const hasPart = scene.part !== null;

  const trySample = async () => {
    try {
      const res = await fetch(SAMPLE.url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await booth.open(new File([await res.blob()], SAMPLE.name));
    } catch (e) {
      ui.setNotice(`Could not open the sample. ${describeError(e)}`);
    }
  };
  const turn = (step: number) => { edit((d) => { d.pose.turntableDeg = deg(turnedBy(d.pose.turntableDeg, step)); }); };

  return (
    <main className="stage" aria-label="Preview" data-focus-tool={state.focusTool || undefined}>
      <div className="canvas-slot" ref={slot} />

      <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden aria-label="Choose an STL or G-code file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file !== undefined) void booth.open(file);
        }} />

      {print.status === "empty" ? (
        <div className="empty">
          <div className="empty-card">
            <Icon name="upload" />
            <h2>{missing?.name ? `Please drop ${missing.name}` : "Drop a print to photograph it"}</h2>
            <p>An <b>.stl</b> is sliced here, with the settings under Part and slicing. A <b>.gcode</b> or <b>.gcode.3mf</b> keeps the slicing it was made with.</p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={() => { picker.current?.click(); }}><Icon name="open" />Choose a file</button>
              <button type="button" className="btn" onClick={() => { void trySample(); }}><Icon name="sample" />Try a sample part</button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="overlays">
        {loading !== null ? (
          <div className="pill" role="status">
            <span className="busy-bar" aria-hidden="true" />
            <span>{sourceName(loading.source)}: {scene.part !== null && loading.stage === "slicing" ? "re-slicing" : stageLabel(loading.stage).toLowerCase()}</span>
          </div>
        ) : null}
        {missing !== null ? (
          <div className="banner share-prompt" role="status" aria-live="polite">
            <p>
              <b>{missing.name ? `Please drop ${missing.name}` : "Please drop the model file"}</b>
              {" — "}scene settings are loaded{missing.error ? ` (${missing.error})` : ""}. Drop it here to open with this exact camera.
            </p>
            <button type="button" className="btn primary" onClick={() => { picker.current?.click(); }}>Choose file</button>
            <button type="button" className="icon-btn" aria-label="Dismiss missing file prompt" title="Dismiss" onClick={() => { ui.setMissingPart(null); }}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {showError ? (
          <div className="banner" role="alert">
            <p>
              <b>{print.loaded === null ? "Could not open the file." : "That did not work."}</b> {print.message}
              {print.loaded === null ? "" : " The last part is still on show."}
            </p>
            <button type="button" className="icon-btn" aria-label="Dismiss the error" title="Dismiss" onClick={() => { ui.dismissPrintError(print); }}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {state.focusTool ? <div className="pill" role="status">Click the part to focus on a point. Escape cancels.</div> : null}
        <Toast />
      </div>

      {hasPart ? (
        <div className="stage-dock">
          <p className="view-hint" aria-hidden="true">
            <span className="for-mouse">Drag to orbit · Scroll to zoom · Right-drag to pan</span>
            <span className="for-touch">Drag to orbit · Pinch to zoom · Two fingers to pan</span>
          </p>
          <div className="turn" role="group" aria-label="Turn the part">
            <button type="button" className="btn" aria-label={`Turn the part left ${TURN_STEP}°`} onClick={() => { turn(-TURN_STEP); }}>
              <Icon name="turnLeft" /><span className="label" aria-hidden="true">Turn</span>
            </button>
            <button type="button" className="btn" aria-label={`Turn the part right ${TURN_STEP}°`} onClick={() => { turn(TURN_STEP); }}>
              <span className="label" aria-hidden="true">Turn</span><Icon name="turnRight" />
            </button>
          </div>
        </div>
      ) : null}

      <PhotoCard />
    </main>
  );
}

/** "Removed Top softbox. Undo": a removal can be taken back right where it was announced. */
function Toast() {
  const { booth, ui } = useHost();
  const { toast } = useUi();
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => { ui.dismissToast(); }, TOAST_MS);
    return () => { clearTimeout(timer); };
  }, [toast, ui]);
  if (toast === null) return null;
  return (
    <div className="pill toast" role="status">
      <span>{toast.text}</span>
      <button type="button" className="btn quiet" aria-label="Undo the removal" onClick={() => { booth.undo(); ui.dismissToast(); }}>
        <Icon name="undo" />Undo
      </button>
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => { ui.dismissToast(); }}>
        <Icon name="close" />
      </button>
    </div>
  );
}
