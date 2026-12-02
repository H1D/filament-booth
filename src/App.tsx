import { useCallback, useEffect } from "react";
import { useFileDrop } from "./ui/file-drop";
import { useHost, useUi, type Host } from "./ui/hooks";
import { HostProvider } from "./ui/host";
import { PhotoCard } from "./ui/PhotoCard";
import { Rail } from "./ui/Rail";
import { Stage } from "./ui/Stage";
import { useUndoKeys } from "./ui/shortcuts";
import { StatusLine } from "./ui/StatusLine";
import { TopBar } from "./ui/TopBar";

function Shell({ canvas }: { canvas: HTMLCanvasElement }) {
  const { booth, ui } = useHost();
  const { focusTool, missingPart } = useUi();
  const open = useCallback((file: File) => { void booth.open(file); }, [booth]);
  const dragging = useFileDrop(open);
  useUndoKeys(booth);

  useEffect(() => {
    if (!focusTool && missingPart === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (focusTool) ui.setFocusTool(false);
      else if (missingPart !== null) ui.setMissingPart(null);
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [focusTool, missingPart, ui]);

  return (
    <div className="app">
      <TopBar />
      <PhotoCard />
      <Stage canvas={canvas} />
      <Rail />
      <StatusLine />
      {dragging ? (
        <div className="drop-overlay" aria-hidden="true">
          <p>Drop to open</p>
        </div>
      ) : null}
    </div>
  );
}

export default function App({ host, canvas }: { host: Host; canvas: HTMLCanvasElement }) {
  return (
    <HostProvider host={host}>
      <Shell canvas={canvas} />
    </HostProvider>
  );
}
