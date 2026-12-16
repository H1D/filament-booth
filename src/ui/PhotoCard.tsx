import { useCallback, useEffect, useRef, useState } from "react";
import type { Photo, StoppedBy } from "../photo/photo";
import { saveFile } from "./download";
import { howMade } from "./how-made";
import { useHost, usePhotoSession, useScene, useScenes } from "./hooks";
import { Icon } from "./icons";
import { QUALITY_LEVELS, formatDuration, formatEta } from "./model";
import type { LiveProgress, Shot } from "./photo-session";

const STATE_LABELS: Record<LiveProgress["state"], string> = {
  preparing: "Preparing", rendering: "Rendering", developing: "Developing",
};

/** The refining image is an ImageBitmap, so it is painted onto a canvas that keeps the film's shape. */
function Refining({ image }: { image: ImageBitmap | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (el === null || image === null) return;
    el.width = image.width;
    el.height = image.height;
    el.getContext("2d")?.drawImage(image, 0, 0);
  }, [image]);
  return image === null
    ? <div className="photo-frame empty" aria-hidden="true" />
    : <canvas ref={canvas} className="photo-frame" aria-label="The photo so far" role="img" />;
}

export function PhotoCard() {
  const { photos, booth } = useHost();
  const { run, shots, shownId, open, sceneId, batchSize, queued } = usePhotoSession();
  const { scenes } = useScenes();
  // While Render all runs, the card says which scene it is on and how far through the queue.
  const nameOf = (id: string | null) => (scenes.length > 1 && id !== null ? scenes.find((s) => s.id === id)?.name ?? null : null);
  // A finished photo looked at while another renders; null shows the one in progress.
  const [peek, setPeek] = useState<number | null>(null);
  const docRev = useScene().docRev;
  const card = useRef<HTMLElement>(null);
  const running = run.phase === "running";
  // A look back belongs to the photo it was taken during: when that one ends, or another starts, it goes.
  const [wasRunning, setWasRunning] = useState(running);
  if (wasRunning !== running) { setWasRunning(running); if (peek !== null) setPeek(null); }
  const peeking = running && peek !== null ? shots.find((s) => s.id === peek) ?? null : null;
  const batch = batchSize > 1 && running && peeking === null ? ` · scene ${batchSize - queued.length} of ${batchSize}` : "";
  const shown = peeking ?? shots.find((s) => s.id === shownId) ?? null;
  // The heading names the scene of what is on show: the one rendering, or the photo's own.
  const sceneName = nameOf(peeking === null && running ? sceneId : shown?.sceneId ?? sceneId);

  // The card is a manual popover: the top layer paints it over the preview without a z-index,
  // while its place in the DOM, right after the top bar, keeps it near in Tab order.
  // It is shown before the effect below moves focus into it: a closed popover cannot take focus.
  useEffect(() => {
    const el = card.current;
    if (open && el !== null && !el.matches(":popover-open")) el.showPopover();
  }, [open]);

  // Someone working by keyboard follows the photo: to Cancel while it renders, to Save when it is done.
  // A mouse click leaves focus where it is; so does focus already somewhere else on purpose.
  useEffect(() => {
    if (!open) return;
    const a = document.activeElement;
    const followed = a === null || a === document.body
      || (a.matches(":focus-visible") && (a.matches(".topbar .photo, .render-all") || a.closest(".stage-dock") !== null));
    if (!followed) return;
    const q = (sel: string) => card.current?.querySelector<HTMLButtonElement>(sel) ?? null;
    // In order of what comes next: Cancel while it renders, then Save, then Try again, and Close only when none is there.
    const target = running ? q("[data-focus=cancel]") : q("[data-focus=save]") ?? q("[data-focus=retry]") ?? q("[data-focus=close]");
    target?.focus();
  }, [open, running, shownId, run.phase]);

  /** Puts the card away and, if focus was in it, gives focus back to the button that takes photos. */
  const close = useCallback(() => {
    const inside = card.current?.contains(document.activeElement) ?? false;
    photos.dismiss();
    if (inside) document.querySelector<HTMLButtonElement>(".topbar .photo")?.focus();
  }, [photos]);



  if (!open) return null;
  const progress = run.phase === "running" ? run.progress : null;
  const fraction = progress?.state === "rendering" ? progress.fraction : null;

  return (
    <section ref={card} className="photo-card" popover="manual" aria-label="Your photo" data-phase={run.phase}>
      <header>
        <h2>Your photo{sceneName === null ? "" : `: ${sceneName}`}{batch}</h2>
        <span className="state" role="status">
          {peeking !== null ? "Done"
            : progress !== null ? STATE_LABELS[progress.state]
            : run.phase === "cancelled" ? "Cancelled"
              : run.phase === "failed" ? "Failed"
                : shown !== null ? "Done" : ""}
        </span>
        <button type="button" className="icon-btn" data-focus="close" aria-label={running ? "Close the photo; it keeps rendering" : "Close the photo"} onClick={close}>
          <Icon name="close" />
        </button>
      </header>

      {peeking !== null ? (
        <>
          <button type="button" className="btn quiet back-to-run"
            onClick={() => {
              setPeek(null);
              // The button goes with the look back; focus goes on to the photo in progress, not to the page.
              requestAnimationFrame(() => { card.current?.querySelector<HTMLButtonElement>("[data-focus=cancel]")?.focus(); });
            }}>
            <Icon name="back" />Back to the photo in progress{fraction === null ? "" : `, ${Math.round(fraction * 100)} percent`}
          </button>
          <Result key={peeking.id} shot={peeking} stale={peeking.photo.docRev !== docRev && booth.scene.part !== null} />
        </>
      ) : progress !== null ? (
        <div className="photo-body">
          <Refining image={progress.state === "rendering" ? progress.image : null} />
          {progress.state === "rendering" && progress.fallback ? <p className="readout" role="status">{progress.fallback}</p> : null}
          <progress aria-label="Photo progress" max={1} value={fraction ?? undefined} />
          <p className="readout">
            {progress.state === "preparing" ? progress.message
              : progress.state === "developing" ? "Developing the final image"
                : `${Math.round((fraction ?? 0) * 100)} percent${progress.etaS === null ? ", estimating the time" : `, ${formatEta(progress.etaS)}`}`}
          </p>
          <div className="actions photo-actions">
            <button type="button" className="btn" disabled={progress.state !== "rendering"} aria-describedby="finish-now-hint"
              onClick={() => { photos.finishNow(); }}>
              Finish now
            </button>
            <button type="button" className="btn quiet" data-focus="cancel" onClick={() => { photos.cancel(); }}>Cancel</button>
          </div>
          <p className="hint" id="finish-now-hint">
            {progress.state === "rendering" ? "Finish now keeps the photo as far as it has got. Cancel keeps nothing."
              : progress.state === "preparing" ? "Finish now is ready once the first pass is in. Cancel keeps nothing."
                : "Developing the finished photo; it is nearly ready."}
          </p>
        </div>
      ) : run.phase === "failed" ? (
        <div className="photo-body">
          <p className="note" data-tone="warn">The photo failed. {run.message}</p>
          <div className="actions photo-actions">
            <button type="button" className="btn primary" data-focus="retry" onClick={() => { photos.take(); }}>Try again</button>
          </div>
        </div>
      ) : run.phase === "cancelled" ? (
        <div className="photo-body">
          <p className="note">Cancelled. Nothing was saved.</p>
          <div className="actions photo-actions">
            <button type="button" className="btn primary" data-focus="retry" onClick={() => { photos.take(); }}>Take it again</button>
          </div>
        </div>
      ) : shown !== null ? (
        <Result key={shown.id} shot={shown} stale={shown.photo.docRev !== docRev && booth.scene.part !== null} />
      ) : null}

      {/* The tray shows once there is a photo to go back to: two or more, or one while another runs or after it failed. */}
      {shots.length > 1 || (shots.length > 0 && run.phase !== "idle") ? (
        <ul className="thumbs" aria-label="Photos taken this session">
          {shots.map((shot, i) => (
            <li key={shot.id}>
              <button type="button" aria-pressed={running ? shot.id === peeking?.id : run.phase === "idle" && shot.id === shownId}
                aria-label={`Photo ${i + 1}${nameOf(shot.sceneId) === null ? "" : ` of ${nameOf(shot.sceneId)}`}, ${shot.photo.width} by ${shot.photo.height}`}
                onClick={() => { if (running) setPeek(shot.id); else photos.show(shot.id); }}>
                <img src={shot.url} alt="" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const qualityName = (samples: number): string =>
  QUALITY_LEVELS.find((q) => Number(q.value) === samples)?.label ?? `${samples} samples`;

function stopText(stoppedBy: Exclude<StoppedBy, { kind: "samples" }>): string {
  return stoppedBy.kind === "time-limit" ? `Stopped at the ${formatDuration(stoppedBy.limitS, true)} limit, so it may be a little noisy.` : "Finished early, so it may be a little noisy.";
}

type SaveState = { readonly to: string } | "saving" | { readonly error: string } | null;
/** Each shot's save, for as long as the shot lives: the card shows one shot at a time. */
const savedShots = new WeakMap<Shot, { readonly to: string }>();

/** "Finder" on a Mac, "Explorer" on Windows; on Linux the folder opens. */
function fileManager(): string | null {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /Mac/.test(ua) ? "Finder" : /Windows/.test(ua) ? "Explorer" : null;
}

/** Copies text with the Clipboard API, or with a selected text area where a web view has none. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // An embedded web view may have no Clipboard API, or refuse it: the old way still works there.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("the clipboard is not available here");
}

/**
 * Where a saved photo went. In a browser, the downloads. In OrcaSlicer, the folder and file, with the
 * whole path a press away and the file a press away in Finder or Explorer.
 */
function SavedTo({ to, inOrca }: { to: string; inOrca: boolean }) {
  const { orca } = useHost();
  const [said, setSaid] = useState("");
  if (!inOrca) return <p className="saved-to" role="status"><Icon name="check" />Saved to {to}.</p>;
  const parts = to.split(/[\\/]/);
  const file = parts.at(-1) ?? to;
  const folder = parts.at(-2) ?? "";
  const manager = fileManager();
  return (
    <div className="saved-to" role="status">
      <p title={to}><Icon name="check" /><span>Saved to <b>{folder}</b></span><span className="saved-file">{file}</span></p>
      <div className="actions">
        <button type="button" className="btn" onClick={() => {
          copyText(to).then(() => { setSaid("Path copied."); }, (e: unknown) => { setSaid(`Could not copy: ${e instanceof Error ? e.message : String(e)}.`); });
        }}><Icon name="copy" />Copy path</button>
        {orca === null ? null : (
          <button type="button" className="btn" onClick={() => {
            orca.reveal(to).then(() => { setSaid(""); }, (e: unknown) => { setSaid(`Could not open ${manager ?? "the folder"}: ${e instanceof Error ? e.message : String(e)}.`); });
          }}><Icon name="open" />{manager === null ? "Open folder" : `Show in ${manager}`}</button>
        )}
      </div>
      {said === "" ? null : <p className="readout">{said}</p>}
    </div>
  );
}

function Result({ shot, stale }: { shot: Shot; stale: boolean }) {
  const { photo } = shot;
  const made = howMade(photo.engine);
  const full = useRef<HTMLDialogElement>(null);
  const { orca } = useHost();
  // Where the photo went, once saved (kept per shot, so going back to it still says so); "saving" while
  // OrcaSlicer writes it; an error as a sentence.
  const [saved, setSaved] = useState<SaveState>(() => savedShots.get(shot) ?? null);
  const save = () => {
    setSaved("saving");
    saveFile(orca, photo.fileName, photo.png).then(
      (to) => { const done = { to }; savedShots.set(shot, done); setSaved(done); },
      (e: unknown) => { setSaved({ error: e instanceof Error ? e.message : String(e) }); },
    );
  };
  const done = saved !== null && typeof saved === "object" && "to" in saved;
  const [actual, setActual] = useState(false);
  const zoom = useRef<HTMLButtonElement>(null);
  return (
    <div className="photo-body">
      <button ref={zoom} type="button" className="photo-zoom" aria-label="View the photo full size" onClick={() => { full.current?.showModal(); }}>
        <img className="photo-frame" src={shot.url} alt={`Finished photo, ${photo.fileName}`} width={photo.width} height={photo.height} />
      </button>
      <p className="readout">{photo.width} × {photo.height} px · {qualityName(photo.targetSamples)} quality</p>
      {photo.stoppedBy.kind === "samples" ? null : <p className="readout" data-stopped-by={photo.stoppedBy.kind}>{stopText(photo.stoppedBy)}</p>}
      {photo.denoising.kind === "failed" ? <p className="readout" data-denoising="failed">Not denoised: {photo.denoising.reason}.</p> : null}
      {made.quick ? <p className="readout" data-engine="quick">{made.words.replace(/^./, (c) => c.toUpperCase())}.</p> : null}
      {stale ? <p className="readout" data-tone="accent">Settings changed since this photo. Take another to see them.</p> : null}
      <div className="actions photo-actions">
        <button type="button" className="btn primary" data-focus="save" aria-disabled={saved === "saving"} onClick={() => { if (saved !== "saving") save(); }}>
          <Icon name="save" />Save
        </button>
        <span className="readout" role="status">{saved === "saving" ? "Saving…" : saved !== null && "error" in saved ? `Not saved: ${saved.error}.` : ""}</span>
      </div>
      {done ? <SavedTo to={saved.to} inOrca={orca !== null} /> : null}
      <p className="hint">{samplesText(photo)}{photo.denoising.kind === "denoised" ? ", denoised" : ""}{made.quick ? "" : `, ${made.words}`}.{done ? "" : ` Saves as ${photo.fileName}${orca === null ? "" : " in your Pictures folder"}.`}</p>
      <dialog ref={full} className="photo-full" aria-label="Photo at full size" data-actual={actual || undefined}
        onClose={() => { zoom.current?.focus(); }}
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="photo-full-frame">
          <img src={shot.url} alt={`Finished photo at full size, ${photo.fileName}`} width={photo.width} height={photo.height} />
        </div>
        <form method="dialog" className="actions">
          {/* Close comes first, so the dialog opens on the way out rather than on a toggle without context. */}
          <button type="submit" className="btn">Close</button>
          <button type="button" className="btn" aria-pressed={actual} onClick={() => { setActual(!actual); }}>
            {actual ? "Fit to screen" : "Actual pixels"}
          </button>
        </form>
      </dialog>
    </div>
  );
}

const samplesText = ({ samples, targetSamples }: Photo): string =>
  samples < targetSamples ? `${samples} of ${targetSamples} samples` : `${samples} samples`;
