/**
 * Welcome.tsx: the splash a new device sees once. A native modal <dialog>
 * (top layer, focus trap and Escape for free) with the booth's own photo and
 * two lines on what it does. Opening a part from it, dropping one on the
 * window, clicking the backdrop or closing it in any other way marks the
 * device as welcomed.
 *
 * It has its own React root, mounted by main.tsx as soon as Booth exists, so it
 * is on screen while the preview's GPU device is still starting. That is why it
 * takes Booth as a prop instead of reading the host context.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import type { Booth } from "../booth";
import { useFileDrop } from "./file-drop";
import { SAMPLE } from "./stage-actions";
import { ACCEPTED_FILES } from "./TopBar";
import { Icon, Mark } from "./icons";
import avif from "./media/welcome.avif";
import webp from "./media/welcome.webp";

/** Written by Gemini 4 Neon from the README; see the PR for the candidates. */
const COPY = {
  kicker: "Filament Booth",
  title: "Every layer line is real",
  body: "Drop an STL or G-code to build the print bead by bead and path trace a studio photo. Everything runs locally on your device.",
  enter: "Enter the booth",
  open: "Open a file",
  sample: "Try a sample",
  alt: "Macro photo of an orange 3D-printed Benchy showing individual layer lines",
} as const;

export function Welcome({ booth, onClose }: { booth: Booth; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const backdropDown = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const close = useCallback(() => { dialog.current?.close(); }, []);
  const open = useCallback((file: File) => { void booth.open(file); close(); }, [booth, close]);
  // While the splash is up it owns file drops: the shell may not be mounted yet, and its
  // overlay would sit under the dialog anyway. The drop target is drawn inside the dialog.
  const dragging = useFileDrop(open, { exclusive: true });

  useEffect(() => {
    const d = dialog.current;
    if (d === null || d.open) return;
    d.showModal();
    // The dialog itself takes the first focus, so a pointer load shows no focus ring and the first Tab reaches the button.
    d.focus();
  }, []);

  // A click on the dialog element itself outside its box is a click on the backdrop. It must
  // also start there, so a text selection dragged out of the card does not close it, and
  // `detail > 0` keeps a keyboard activation from ever reading as one.
  const outside = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target !== e.currentTarget) return false;
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const onPointerDown = (e: PointerEvent<HTMLDialogElement>) => { backdropDown.current = e.button === 0 && outside(e); };
  const onClick = (e: MouseEvent<HTMLDialogElement>) => {
    const started = backdropDown.current;
    backdropDown.current = false;
    if (started && e.detail > 0 && outside(e)) close();
  };

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Escape is the keyboard way out, built into the dialog.
    <dialog ref={dialog} className="welcome" tabIndex={-1} aria-labelledby="welcome-title" aria-describedby="welcome-body"
      onClose={onClose} onPointerDown={onPointerDown} onClick={onClick}>
      <picture className="welcome-photo">
        <source srcSet={avif} type="image/avif" />
        <img src={webp} alt={COPY.alt} width={1800} height={900} fetchPriority="high" />
      </picture>
      <div className="welcome-text">
        <p className="welcome-kicker"><Mark />{COPY.kicker}</p>
        <h1 id="welcome-title">{COPY.title}</h1>
        <p id="welcome-body">{COPY.body}</p>
        {failed === null ? null : <p className="note" data-tone="warn" role="alert">{failed}</p>}
        <div className="welcome-actions">
          <button type="button" className="btn primary welcome-cta" onClick={close}>{COPY.enter}</button>
          <button type="button" className="btn welcome-file" onClick={() => { picker.current?.click(); }}>
            <Icon name="open" />{COPY.open}
          </button>
          <button type="button" className="btn quiet welcome-sample" onClick={() => {
            // The splash waits for the file, so a failure is said here rather than lost behind it.
            void fetch(SAMPLE.url).then(async (res) => {
              if (!res.ok) throw new Error(`the server said ${res.status}`);
              const file = new File([await res.blob()], SAMPLE.name);
              close();
              await booth.open(file);
            }).catch((e: unknown) => { setFailed(`Could not load the sample: ${e instanceof Error ? e.message : String(e)}. Open a file of your own instead.`); });
          }}>
            <Icon name="sample" />{COPY.sample}
          </button>
        </div>
      </div>
      <input ref={picker} type="file" accept={ACCEPTED_FILES} hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file === undefined) return;
          open(file);
        }} />
      {dragging ? <div className="drop-overlay welcome-drop" aria-hidden="true"><p>Drop to open</p></div> : null}
    </dialog>
  );
}
