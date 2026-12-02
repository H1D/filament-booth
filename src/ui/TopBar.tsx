import { useRef } from "react";
import { AgentBadge } from "./AgentPanel";
import { useHistory, useHost, usePhotoSession, usePrint } from "./hooks";
import { Icon, Mark } from "./icons";
import { useShareLink } from "./share-link";

export const ACCEPTED_FILES = ".stl,.gcode,.3mf";

export function TopBar() {
  const { booth, photos, ui } = useHost();
  const print = usePrint();
  const { run } = usePhotoSession();
  const { canUndo, canRedo } = useHistory();
  const share = useShareLink();
  const picker = useRef<HTMLInputElement>(null);
  const hasPart = print.status === "ready" || (print.status === "error" && print.loaded !== null);
  const rendering = run.phase === "running";

  return (
    <header className="topbar">
      <h1 className="brand"><Mark /><span>Filament Booth</span></h1>

      <button type="button" className="btn open-file" aria-label="Open file" onClick={() => { picker.current?.click(); }}>
        <Icon name="open" /><span className="label" aria-hidden="true">Open file</span>
      </button>
      <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden aria-label="Open an STL or G-code file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file !== undefined) void booth.open(file);
        }} />

      <div className="spacer" />

      <AgentBadge />

      <div className="history" role="group" aria-label="History">
        <button type="button" className="btn quiet" disabled={!canUndo} aria-keyshortcuts="Control+Z Meta+Z"
          aria-label="Undo" onClick={() => { booth.undo(); }}>
          <Icon name="undo" /><span className="label" aria-hidden="true">Undo</span>
        </button>
        <button type="button" className="btn quiet" disabled={!canRedo} aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
          aria-label="Redo" onClick={() => { booth.redo(); }}>
          <Icon name="redo" /><span className="label" aria-hidden="true">Redo</span>
        </button>
      </div>

      <button type="button" className="btn share" aria-label="Share: copy a link to this setup"
        onClick={() => { void share.copy(); }}>
        <Icon name="share" /><span className="label" aria-hidden="true">{share.copied ? "Copied" : "Copy link"}</span>
      </button>

      {/* aria-disabled, not disabled: the button stays focusable and a press says why nothing happens. */}
      <button type="button" className="photo" aria-disabled={!hasPart || rendering} aria-describedby="photo-why"
        onClick={() => {
          if (!hasPart) ui.toast("Open a part first: drop an STL or G-code, or try the sample.", { undo: false });
          else if (rendering) ui.toast("A photo is already rendering. Its card has Finish now and Cancel.", { undo: false });
          else photos.take();
        }}>
        <Icon name="camera" />Take photo
      </button>
      <span id="photo-why" className="sr-only">
        {!hasPart ? "Open a part first." : rendering ? "A photo is rendering." : "Renders a photo of what the preview shows."}
      </span>
    </header>
  );
}
