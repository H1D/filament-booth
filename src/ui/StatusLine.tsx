import { useHost, usePrint, useScene, useUi } from "./hooks";
import { sourceName, stageLabel } from "./model";

/** One line at the foot of the window: what the booth is doing, then what the viewport says, then the film size. */
export function StatusLine() {
  const { ui } = useHost();
  const print = usePrint();
  const scene = useScene();
  const state = useUi();

  // A dismissed error leaves the status line too.
  const showError = print.status === "error" && state.dismissedPrint !== print;
  const what = (() => {
    switch (print.status) {
      case "empty": return "No part open";
      case "loading": return `${stageLabel(print.stage)}, ${sourceName(print.source)}`;
      case "ready": return `${sourceName(print.loaded.source)} ready`;
      case "error": return showError ? print.message : print.loaded === null ? "No part open" : `${sourceName(print.loaded.source)} ready`;
    }
  })();

  return (
    <footer className="statusline">
      <span className="status-main" role="status" data-tone={showError ? "warn" : undefined}>{what}</span>
      {state.notice === null ? null : (
        <span className="status-notice" role="status" data-tone="warn">
          {state.notice}
          <button type="button" className="btn quiet" onClick={() => { ui.setNotice(null); }}>Dismiss</button>
        </span>
      )}
      <span className="spacer" />
      {state.viewportStatus === "" ? null : <span className="status-viewport">{state.viewportStatus}</span>}
      <span className="status-film">{scene.film.width} by {scene.film.height} px, {scene.film.samples} samples</span>
    </footer>
  );
}
