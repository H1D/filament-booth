import { useEffect, useRef } from "react";
import { AgentBadge } from "./AgentPanel";
import { useHistory, useHost, usePhotoSession, usePrint } from "./hooks";
import { Icon, Mark } from "./icons";
import { stepHistory } from "./history-note";
import { useShareLink } from "./share-link";

export const ACCEPTED_FILES = ".stl,.3mf,.obj,.gcode,.gco,.g,.bgcode";

/** The keys that take a photo from anywhere, in words. */
export const PHOTO_KEYS_WORDS = "Ctrl+Enter (⌘+Enter on a Mac)";

export function TopBar() {
  const { booth, photos, ui, orca } = useHost();
  const print = usePrint();
  const { run } = usePhotoSession();
  const { canUndo, canRedo } = useHistory();
  const share = useShareLink();
  const picker = useRef<HTMLInputElement>(null);
  const hasPart = print.status === "ready" || (print.status === "error" && print.loaded !== null);
  const rendering = run.phase === "running";
  const takeOrShow = () => {
    if (!hasPart) ui.toast(orca === null ? "Open a part first: drop an STL or G-code, or try the sample." : "Slice the plate in OrcaSlicer first: Slice plate, on the Prepare tab.");
    else if (rendering) photos.reopen();
    else photos.take();
  };
  // Ctrl+Enter (Cmd+Enter) takes the photo from wherever focus is, so it is never a long way back up the rail.
  const take = useRef(takeOrShow);
  useEffect(() => { take.current = takeOrShow; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]") !== null) return;
      e.preventDefault();
      take.current();
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, []);

  return (
    <header className="topbar">
      <h1 className="brand"><Mark /><span>Filament Booth</span></h1>

      {/* In OrcaSlicer the part is the plate OrcaSlicer slices: no file to open, no link to share, no agent. */}
      {orca === null ? <>
        <button type="button" className="btn open-file" onClick={() => { picker.current?.click(); }}>
          <Icon name="open" /><span className="label">Open<span className="long"> file</span></span>
        </button>
        <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden aria-label="Open an STL or G-code file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file !== undefined) void booth.open(file);
          }} />
      </> : null}

      <div className="spacer" />

      {orca === null ? <AgentBadge /> : null}

      <div className="history" role="group" aria-label="History">
        <button type="button" className="btn quiet" disabled={!canUndo} aria-keyshortcuts="Control+Z Meta+Z"
          onClick={() => { stepHistory(booth, ui, "undo"); }}>
          <Icon name="undo" /><span className="label">Undo</span>
        </button>
        <button type="button" className="btn quiet" disabled={!canRedo} aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
          onClick={() => { stepHistory(booth, ui, "redo"); }}>
          <Icon name="redo" /><span className="label">Redo</span>
        </button>
      </div>

      {orca === null ? <>
        <button type="button" className="btn share" aria-describedby="copy-link-why" onClick={() => { void share.copy(); }}>
          <Icon name="share" /><span className="label">{share.copied ? "Copied" : "Copy link"}</span>
        </button>
        <span id="copy-link-why" className="sr-only">A link to this setup, to share it.</span>
      </> : null}

      {/* aria-disabled, not disabled: the button stays focusable and a press says why nothing happens. */}
      <button type="button" className="photo" aria-disabled={!hasPart} aria-describedby="photo-why" aria-keyshortcuts="Control+Enter Meta+Enter"
        onClick={takeOrShow}>
        <Icon name="camera" />Take photo
      </button>
      <span id="photo-why" className="sr-only">
        {!hasPart ? (orca === null ? "Open a part first." : "Slice the plate in OrcaSlicer first.") : rendering ? "A photo is rendering; this shows it." : `Renders a photo of what the preview shows. ${PHOTO_KEYS_WORDS} does it from anywhere.`}
      </span>
    </header>
  );
}
