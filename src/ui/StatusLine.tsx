import { usePrint, useScene, useUi } from "./hooks";
import { sourceName, stageLabel } from "./model";

/** One line at the foot of the window: what the booth is doing, then what the viewport says, then the film size. */
export function StatusLine() {
  const print = usePrint();
  const scene = useScene();
  const state = useUi();

  // A dismissed error leaves the status line too.
  const showError = print.status === "error" && state.dismissedPrint !== print;
  const what = (() => {
    switch (print.status) {
      case "empty": return "No part open";
      case "loading": return `${stageLabel(print.stage)}, ${sourceName(print.source)}`;
      case "ready": return state.previewPending ? "Drawing the preview" : `${sourceName(print.loaded.source)} ready`;
      case "error": return showError ? print.message : print.loaded === null ? "No part open" : `${sourceName(print.loaded.source)} ready`;
    }
  })();

  return (
    <footer className="statusline">
      <span className="status-main" data-tone={showError ? "warn" : undefined}>{what}</span>
      <span className="spacer" />
      {state.viewportStatus === "" ? null : <span className="status-viewport">Preview {state.viewportStatus}</span>}
      <span className="status-film">{scene.film.width} by {scene.film.height} px, {scene.film.samples} samples</span>
    </footer>
  );
}
