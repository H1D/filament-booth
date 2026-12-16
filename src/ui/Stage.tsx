import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { deg, m } from "../document";
import { framePart } from "../scene";
import { describeError, useDoc, useEdit, useHost, useOrca, usePhotoSession, usePrint, useScene, useUi } from "./hooks";
import { Icon } from "./icons";
import { sourceName, stageLabel } from "./model";
import { SAMPLE, TURN_STEP, coarse, lastInput, turnedBy } from "./stage-actions";
import { ACCEPTED_FILES } from "./TopBar";
import type { OrcaPhase } from "../orca/link";

const TOAST_MS = 10000;
/**
 * The preview and everything laid over it. The canvas belongs to whoever
 * made it (the viewport, or a stand-in): this only gives it a place.
 */
export function Stage({ canvas }: { canvas: HTMLCanvasElement }) {
  const { booth, ui } = useHost();
  const print = usePrint();
  const scene = useScene();
  const state = useUi();
  const orca = useOrca();
  const slot = useRef<HTMLDivElement>(null);

  const edit = useEdit();
  const doc = useDoc();
  const { shots, open: cardOpen, run } = usePhotoSession();
  const { photos } = useHost();
  useEffect(() => {
    // The slot around the canvas is the preview's one name and role for assistive technology.
    canvas.setAttribute("aria-hidden", "true");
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
  const turn = (step: number) => {
    const to = turnedBy(doc.pose.turntableDeg, step);
    edit((d) => { d.pose.turntableDeg = deg(to); });
    setSaid(`Turned to ${Math.round(to)}°.`);
  };

  // One quiet place that says what just happened: a part opened, a turn.
  const [said, setSaid] = useState("");
  const readyName = print.status === "ready" ? sourceName(print.loaded.source) : null;
  useEffect(() => {
    if (readyName === null) return;
    setSaid(`${readyName} is open.`);
    // The empty card that had focus is gone. Someone on the keyboard goes on from the preview, where
    // the part now is; after a click, focus is left alone so the mouse hints stay.
    if ((document.activeElement === null || document.activeElement === document.body) && lastInput() === "keyboard") slot.current?.focus();
  }, [readyName]);
  const frame = () => {
    const mesh = scene.part?.mesh;
    if (mesh === undefined) return;
    edit((d) => { Object.assign(d.camera, framePart(mesh, d.camera, d.output.aspect)); });
    setSaid("The part is framed in the view again.");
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
    const zoom = (k: number) => {
      booth.continuous(() => { edit((d) => { d.camera.distance = m(Math.min(Math.max(d.camera.distance * k, 0.02), 20)); }); });
    };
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
    sayView();
  };

  // What keyboard orbiting did, said once the keys stop, as a turn of the part is.
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sayView = () => {
    if (viewTimer.current !== null) clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => {
      const c = booth.doc.camera;
      setSaid(`Camera ${Math.round(c.elevation)}° above the floor, ${Math.round(c.azimuth)}° around, ${(c.distance * 100).toFixed(0)} cm away.`);
    }, 600);
  };
  const noPart = print.status === "empty" || (print.status === "error" && print.loaded === null);
  const opening = orca !== null && !hasPart && loading !== null;
  const drawing = orca !== null && state.previewPending && loading === null;
  const reopenLast = () => { if (lastPart !== null) void booth.open(lastPart); };

  return (
    <main className="stage" aria-label="Preview" data-focus-tool={state.focusTool || undefined}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the preview is operated with the arrow keys, as its description says. */}
      {/* data-pointer marks focus that came from a click, so the keyboard hint and ring show only for the keyboard. */}
      <div className="canvas-slot" ref={slot} tabIndex={hasPart ? 0 : -1} role="group" aria-roledescription="3D preview"
        aria-label="Preview. Arrow keys move the camera, plus and minus zoom, F frames the part." onKeyDown={(e) => { delete e.currentTarget.dataset.pointer; onPreviewKey(e); }}
        onPointerDown={(e) => { e.currentTarget.dataset.pointer = ""; }}
        onBlur={(e) => { delete e.currentTarget.dataset.pointer; }} />
      <p className="sr-only" role="status">{said}</p>

      <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden aria-label="Choose an STL or G-code file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file !== undefined) void booth.open(file);
        }} />

      {orca !== null && (noPart || opening || drawing) ? (
        <OrcaEmpty phase={orca.phase} message={orca.message} name={orca.name}
          stage={opening ? stageLabel(loading.stage) : drawing ? "Drawing the preview" : null} />
      ) : null}
      {noPart && orca === null ? (
        <div className="empty">
          <div className="empty-card">
            <span className="empty-mark"><Icon name="upload" /></span>
            <h2>{missing?.name ? `Please drop ${missing.name}` : <>
              <span className="for-mouse">Drop a 3D print here to photograph it</span>
              <span className="for-touch">Open a 3D print to photograph it</span>
            </>}</h2>
            <p>Open an <b>.stl</b>, <b>.3mf</b> or <b>.obj</b>, or G-code from Bambu Studio, OrcaSlicer, PrusaSlicer or Cura. You get a studio preview, then a product photo with every layer line.</p>
            <div className="actions">
              {lastPart !== null && missing === null ? (
                <button type="button" className="btn primary" onClick={reopenLast}><Icon name="open" />Reopen {lastPart.name}</button>
              ) : null}
              <button type="button" className={lastPart !== null && missing === null ? "btn" : "btn primary"} onClick={() => { picker.current?.click(); }}>
                <Icon name="open" />Choose a file
              </button>
              <button type="button" className="btn" onClick={() => { void trySample(); }}><Icon name="sample" />Try a sample part</button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="overlays">
        {orca !== null && hasPart && !drawing && loading === null ? <OrcaBanner phase={orca.phase} name={orca.name} message={orca.message} /> : null}
        {loading !== null && !opening ? (
          <div className="pill" role="status">
            <span className="busy-bar" aria-hidden="true" />
            <span>{sourceName(loading.source)}: {scene.part !== null && loading.stage === "slicing" ? "re-slicing" : stageLabel(loading.stage).toLowerCase()}</span>
          </div>
        ) : null}
        {missing !== null && !noPart ? (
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
        {state.focusTool ? (
          // A finger has no Escape key, so the tool has its own Cancel here, by the part.
          <div className="pill focus-pill">
            <span>{coarse() ? "Tap the part to focus on a point." : "Click the part to focus on a point. Escape cancels."}</span>
            <button type="button" className="btn quiet" onClick={() => { ui.setFocusTool(false); }}>Cancel</button>
          </div>
        ) : null}
        {state.notice === null ? null : (
          <div className="banner notice" role="status">
            <p>{state.notice}</p>
            <button type="button" className="icon-btn" aria-label="Dismiss the notice" onClick={() => { ui.setNotice(null); }}>
              <Icon name="close" />
            </button>
          </div>
        )}
        <Toast />
      </div>

      {hasPart ? (
        <div className="stage-dock">
          {/* The preview cannot show how dark these looks come out; said where the person is looking. */}
          {doc.lookBase === "dark" || doc.lookBase === "rim" || doc.lookBase === "raking"
            ? <p className="view-hint look-note">The photo comes out darker than this preview.</p> : null}
          <p className="view-hint" aria-hidden="true">
            <span className="for-mouse">Drag to move the camera, down to look from above · Scroll to zoom · Turn spins the part</span>
            <span className="for-touch">Drag to turn the view · Pinch to zoom · Turn spins the part</span>
            <span className="for-keys">Arrow keys move the camera · + and − zoom · F frames the part</span>
          </p>
          <div className="turn">
            {!cardOpen && (run.phase === "running" || shots.length > 0) ? (
              <button type="button" className="btn" onClick={() => { photos.reopen(); }}>
                <Icon name="camera" />
                {run.phase === "running"
                  ? `Photo ${run.progress.state === "rendering" ? `${Math.round(run.progress.fraction * 100)}%` : "starting"}`
                  : `Photos (${shots.length})`}
              </button>
            ) : null}
            <button type="button" className="btn" aria-describedby="frame-why" onClick={frame}>
              <Icon name="frame" /><span className="label">Frame</span>
            </button>
            <span id="frame-why" className="sr-only">Fits the part in the view again, as the camera first saw it.</span>
            <div className="turn-group" role="group" aria-label="Turn the part">
              <button type="button" className="btn" aria-label={`Turn left ${TURN_STEP}°`} onClick={() => { turn(-TURN_STEP); }}>
                <Icon name="turnLeft" /><span className="label">Turn left<span className="long"> {TURN_STEP}°</span></span>
              </button>
              <span className="turn-angle"><span className="sr-only">Turned </span>{Math.round(doc.pose.turntableDeg)}°</span>
              <button type="button" className="btn" aria-label={`Turn right ${TURN_STEP}°`} onClick={() => { turn(TURN_STEP); }}>
                <Icon name="turnRight" /><span className="label">Turn right<span className="long"> {TURN_STEP}°</span></span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

/** In OrcaSlicer, before a slice is open: what to do there, or what is on its way. */
function OrcaEmpty({ phase, message, name, stage }: {
  phase: OrcaPhase; message: string | null; name: string | null; stage: string | null;
}) {
  const title = stage ?? (phase === "connecting" ? "Connecting to OrcaSlicer"
    : phase === "slicing" ? "OrcaSlicer is slicing the plate" : phase === "receiving" ? "Receiving G-code" : null);
  const busy = title !== null;
  return (
    <div className="empty orca-empty">
      <div className="empty-card" role="status">
        <span className="empty-mark"><Icon name={busy ? "sample" : "camera"} /></span>
        {busy ? <>
          <h2>{title}</h2>
          {name === null ? null : <p>{name}</p>}
          <span className="busy-bar" aria-hidden="true" />
        </> : <>
          <h2>Slice the plate to photograph it</h2>
          {phase === "failed" && message !== null ? <p>The last slice could not be opened: {sentence(message)}</p> : null}
          <p>Press <b>Slice plate</b> on the <b>Prepare</b> tab (Ctrl+R). The sliced plate opens here, in your filament's colour and finish, ready for a photo of every layer line.</p>
        </>}
      </div>
    </div>
  );
}

/** In OrcaSlicer, over a slice on show: a new one coming, or the plate changed since. */
function OrcaBanner({ phase, name, message }: { phase: OrcaPhase; name: string | null; message: string | null }) {
  if (phase === "slicing" || phase === "receiving") {
    return (
      <div className="pill" role="status">
        <span className="busy-bar" aria-hidden="true" />
        <span>{phase === "slicing" ? "OrcaSlicer is slicing" : `Opening the new slice${name === null ? "" : ` of ${name}`}`}</span>
      </div>
    );
  }
  if (phase === "stale") {
    return (
      <div className="banner notice orca-stale" role="status">
        <p><b>The plate changed after this slice.</b> Slice it again in OrcaSlicer to photograph the change.</p>
      </div>
    );
  }
  if (phase === "failed") {
    return (
      <div className="banner" role="alert">
        <p><b>The new slice could not be opened.</b> {message === null ? "" : sentence(message)} The last slice is still on show.</p>
      </div>
    );
  }
  return null;
}

/** A file error as one sentence: "notes.txt: drop an .stl file" ends with a full stop. */
function sentence(text: string): string {
  const t = text.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/**
 * "Removed Top softbox. Undo": a change that threw something away can be put
 * back right where it was announced. Its Undo restores exactly that, as a new
 * edit, so edits made since cannot get in the way. When the button that did it
 * has gone (a removed row), focus moves to Undo rather than to the page. The
 * toast waits while it is pointed at or focused.
 */
function Toast() {
  const { ui, booth } = useHost();
  const { toast } = useUi();
  const box = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  const message = useId();
  const [held, setHeld] = useState(false);
  // A toast that goes while pointed at or focused (Undo, Dismiss, Escape) fires no leave or blur, so the
  // hold ends with it; otherwise the next toast would never time out.
  const [shown, setShown] = useState(toast);
  if (shown !== toast) {
    setShown(toast);
    if (toast === null) setHeld(false);
  }
  /** Where focus was before it came into the toast, to go back to. */
  const cameFrom = useRef<Element | null>(null);
  // A toast belongs to the scene on show when it came: its Undo would write that scene's settings into
  // another. A note that only informs ("Open a part first") also goes once the part it asked for is open.
  useEffect(() => {
    if (toast === null) return;
    const scene = booth.activeSceneId;
    let had = booth.scene.part !== null;
    return booth.subscribe(() => {
      const has = booth.scene.part !== null;
      if (booth.activeSceneId !== scene || (toast.restore === null && has && !had)) ui.dismissToast();
      had = has;
    });
  }, [toast, booth, ui]);
  useEffect(() => {
    if (toast === null || held) return;
    const timer = setTimeout(() => { ui.dismissToast(); }, TOAST_MS);
    return () => { clearTimeout(timer); };
  }, [toast, ui, held]);
  // A toast that had focus and is replaced (Ctrl+Z pressed on its Undo) hands focus to the new one.
  const hadFocus = useRef(false);
  useEffect(() => {
    // Only a toast replaced by the next one hands focus on; one that went away has nothing to hand.
    if (toast === null) { hadFocus.current = false; return; }
    const lost = document.activeElement === null || document.activeElement === document.body;
    // A message after a key press takes focus to its Undo (also when the pressed button went away with
    // what it removed); after a click focus stays where the person left it.
    if (toast?.restore && lastInput() === "keyboard" && (toast.take || lost)) undo.current?.focus();
    else if (toast !== null && lost && hadFocus.current) box.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [toast]);
  // The words go into a status region that is always there, so a screen reader hears each new message;
  // a region that arrives already holding its words is often not read at all.
  // The same words twice (two Undos in Lights) differ by an invisible mark, so the second is read too.
  const said = <div className="sr-only" role="status">{toast === null ? "" : `${toast.text}${toast.id % 2 === 0 ? "\u200b" : ""}`}</div>;
  if (toast === null) return said;
  const restore = toast.restore;
  const anchor = toast.anchor;

  /** Closes the toast; if focus was in it, sends focus to its anchor, or back where it came from. */
  const done = () => {
    const inside = box.current?.contains(document.activeElement) ?? false;
    const back = cameFrom.current;
    ui.dismissToast();
    if (!inside) return;
    requestAnimationFrame(() => {
      // The first anchor that is on screen: one inside a closed fold cannot take focus, and focus would fall to the page.
      const anchored = anchor?.map((sel) => document.querySelector<HTMLElement>(sel)).find((el) => el !== null && el.checkVisibility());
      const to = anchored
        ?? (back instanceof HTMLElement && back.isConnected ? back : null)
        ?? document.querySelector<HTMLElement>(".topbar .photo");
      to?.focus();
    });
  };

  return (
    <>
    {said}
    <div ref={box} className="pill toast"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); done(); } }}
      onPointerEnter={() => { setHeld(true); }} onPointerLeave={() => { setHeld(false); }}
      onFocus={(e) => { setHeld(lastInput() === "keyboard"); hadFocus.current = true; if (!box.current?.contains(e.relatedTarget)) cameFrom.current = e.relatedTarget; }}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) { setHeld(false); if (e.relatedTarget !== null) hadFocus.current = false; } }}>
      <span id={message}>{toast.text}</span>
      {restore !== null ? (
        <button ref={undo} type="button" className="btn quiet" aria-describedby={message} onClick={() => { restore(); done(); }}>
          <Icon name="undo" />Undo
        </button>
      ) : null}
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={done}>
        <Icon name="close" />
      </button>
    </div>
    </>
  );
}
