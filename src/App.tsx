import { useCallback, useEffect } from "react";
import { useFileDrop } from "./ui/file-drop";
import { useHost, type Host } from "./ui/hooks";
import { HostProvider } from "./ui/host";
import { PhotoCard } from "./ui/PhotoCard";
import { Rail } from "./ui/Rail";
import { Stage } from "./ui/Stage";
import { useUndoKeys } from "./ui/shortcuts";
import { StatusLine } from "./ui/StatusLine";
import { TopBar } from "./ui/TopBar";

function Shell({ canvas }: { canvas: HTMLCanvasElement }) {
  const { booth, ui, photos, orca } = useHost();
  // In OrcaSlicer the booth photographs what OrcaSlicer slices, so a dropped file is not opened (or sliced) here.
  const open = useCallback((file: File) => {
    if (orca === null) void booth.open(file);
    else ui.toast("In OrcaSlicer the booth photographs the plate you slice: press Slice plate on the Prepare tab.");
  }, [booth, orca, ui]);
  const dragging = useFileDrop(open);
  useUndoKeys(booth, ui);

  // One Escape does one thing, nearest first. Typing in a field (it marks the key used), a dialog and an
  // open menu take their own. Then the focus tool (a mode the person just entered); then the photo card
  // when focus is in it; then a message, the missing-file prompt, a notice and an error banner; then the
  // photo card, which gives focus back to Take photo if it had it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.target instanceof HTMLSelectElement) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const card = document.querySelector(".photo-card");
      if ([...document.querySelectorAll("[popover]")].some((p) => p !== card && p.matches(":popover-open"))) return;
      const s = ui.state.get();
      const cardOpen = photos.state.get().open;
      const inCard = cardOpen && (card?.contains(document.activeElement) ?? false);
      const error = document.querySelector<HTMLButtonElement>(".stage .banner[role=alert] .icon-btn");
      if (s.focusTool) ui.setFocusTool(false);
      else if (inCard) {
        photos.dismiss();
        document.querySelector<HTMLButtonElement>(".topbar .photo")?.focus();
      }
      else if (s.toast !== null) ui.dismissToast();
      else if (s.missingPart !== null) ui.setMissingPart(null);
      else if (s.notice !== null) ui.setNotice(null);
      else if (error !== null) error.click();
      else if (cardOpen) photos.dismiss();
      // Nothing of the app's was open: the key stays the browser's (leaving full screen, stopping a load).
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [ui, photos]);

  return (
    <div className="app" data-host={orca === null ? undefined : "orca"}>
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
