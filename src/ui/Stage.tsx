import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { deg, m } from "../document";
import { framePart } from "../scene";
import { describeError, useDoc, useEdit, useHost, usePhotoSession, usePrint, useScene, useUi } from "./hooks";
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
  const doc = useDoc();
  const { shots, open: cardOpen, run } = usePhotoSession();
  const { photos } = useHost();
  useEffect(() => {
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Studio preview of the part. Drag to turn the view, scroll to zoom.");
    slot.current?.append(canvas);
    return () => { canvas.remove(); };
  }, [canvas]);

  // A part opened on an earlier visit, offered again while nothing is open.
  const [lastPart, setLastPart] = useState<File | null>(null);
  useEffect(() => {
    if (print.status !== "empty") return;
    let live = true;
    void booth.lastPartFile().then((f) => { if (live) setLastPart(f); }, () => {});
    return () => { live = false; };
  }, [booth, print.status]);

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
  const frame = () => {
    const mesh = scene.part?.mesh;
    if (mesh !== undefined) edit((d) => { Object.assign(d.camera, framePart(mesh, d.camera, d.output.aspect)); });
  };

  /** The preview takes focus: arrows orbit (Shift for bigger steps), + and - zoom, F frames the part. */
  const onPreviewKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!hasPart || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 15 : 5;
    const orbit = (dAz: number, dEl: number) => {
      booth.continuous(() => {
        edit((d) => {
          d.camera.azimuth = deg(((d.camera.azimuth + dAz + 540) % 360) - 180);
          d.camera.elevation = deg(Math.max(-89, Math.min(89, d.camera.elevation + dEl)));
        });
      });
    };
    const zoom = (k: number) => { booth.continuous(() => { edit((d) => { d.camera.distance = m(d.camera.distance * k); }); }); };
    switch (e.key) {
      case "ArrowLeft": orbit(step, 0); break;
      case "ArrowRight": orbit(-step, 0); break;
      case "ArrowUp": orbit(0, step); break;
      case "ArrowDown": orbit(0, -step); break;
      case "+": case "=": zoom(0.9); break;
      case "-": case "_": zoom(1 / 0.9); break;
      case "f": case "F": frame(); break;
      default: return;
    }
    e.preventDefault();
  };
  const noPart = print.status === "empty" || (print.status === "error" && print.loaded === null);
  const reopenLast = () => { if (lastPart !== null) void booth.open(lastPart); };

  return (
    <main className="stage" aria-label="Preview" data-focus-tool={state.focusTool || undefined}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the preview is operated with the arrow keys, as its description says. */}
      <div className="canvas-slot" ref={slot} tabIndex={hasPart ? 0 : -1} role="group" aria-roledescription="3D preview"
        aria-label="Preview. Arrow keys orbit, plus and minus zoom, F frames the part." onKeyDown={onPreviewKey} />

      <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden aria-label="Choose an STL or G-code file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file !== undefined) void booth.open(file);
        }} />

      {noPart ? (
        <div className="empty">
          <div className="empty-card">
            <span className="empty-mark"><Icon name="upload" /></span>
            <h2>{missing?.name ? `Please drop ${missing.name}` : "Drop a 3D print here to photograph it"}</h2>
            <p>Open an <b>.stl</b>, <b>.gcode</b> or <b>.gcode.3mf</b>. You get a studio preview, then a product photo with every layer line.</p>
            <div className="actions">
              {lastPart !== null && missing === null ? (
                <button type="button" className="btn primary" onClick={reopenLast}><Icon name="open" />Reopen {lastPart.name}</button>
              ) : null}
              <button type="button" className={lastPart !== null && missing === null ? "btn" : "btn primary"} onClick={() => { picker.current?.click(); }}>
                <Icon name="open" />Open file
              </button>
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
            <button type="button" className="btn primary" onClick={() => { picker.current?.click(); }}>Open file</button>
            <button type="button" className="icon-btn" aria-label="Dismiss missing file prompt" onClick={() => { ui.setMissingPart(null); }}>
              <Icon name="close" />
            </button>
          </div>
        ) : null}
        {showError ? (
          <div className="banner" role="alert">
            <p>
              <b>{print.loaded === null ? "Could not open the file." : "That did not work."}</b> {sentence(print.message)}
              {print.loaded === null ? "" : " The last part is still on show."}
            </p>
            <button type="button" className="icon-btn" aria-label="Dismiss the error" onClick={() => { ui.dismissPrintError(print); }}>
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
          <div className="turn">
            {shots.length > 0 && !cardOpen && run.phase !== "running" ? (
              <button type="button" className="btn" onClick={() => { photos.reopen(); }}>
                <Icon name="camera" />Photos ({shots.length})
              </button>
            ) : null}
            <button type="button" className="btn" aria-label="Frame the part: fit it in the view again" onClick={frame}>
              <Icon name="focus" /><span className="label" aria-hidden="true">Frame</span>
            </button>
            <div className="turn-group" role="group" aria-label="Turn the part">
              <button type="button" className="btn" aria-label={`Turn the part left ${TURN_STEP}°`} onClick={() => { turn(-TURN_STEP); }}>
                <Icon name="turnLeft" /><span className="label" aria-hidden="true">Left</span>
              </button>
              <span className="turn-angle" aria-live="polite"><span className="sr-only">Turned </span>{Math.round(doc.pose.turntableDeg)}°</span>
              <button type="button" className="btn" aria-label={`Turn the part right ${TURN_STEP}°`} onClick={() => { turn(TURN_STEP); }}>
                <span className="label" aria-hidden="true">Right</span><Icon name="turnRight" />
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

/** A file error as one sentence: "notes.txt: drop an .stl file" ends with a full stop. */
function sentence(text: string): string {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/**
 * "Removed Top softbox. Undo": a change that threw something away can be taken
 * back right where it was announced. The toast goes as soon as anything else
 * changes, so its Undo can never take back a later edit.
 */
function Toast() {
  const { booth, ui } = useHost();
  const { toast } = useUi();
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => { ui.dismissToast(); }, TOAST_MS);
    const stop = booth.subscribe(() => { ui.dismissToast(); });
    return () => { clearTimeout(timer); stop(); };
  }, [toast, ui, booth]);
  if (toast === null) return null;
  return (
    <div className="pill toast" role="status">
      <span>{toast.text}</span>
      {toast.undo ? (
        <button type="button" className="btn quiet" aria-label={`Undo: ${toast.text}`} onClick={() => { booth.undo(); ui.dismissToast(); }}>
          <Icon name="undo" />Undo
        </button>
      ) : null}
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => { ui.dismissToast(); }}>
        <Icon name="close" />
      </button>
    </div>
  );
}
