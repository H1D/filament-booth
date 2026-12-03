/**
 * file-drop.ts: dropping a part anywhere on the window opens it. The shell
 * listens for the whole session; the welcome splash, while it is up, takes the
 * drop exclusively (the shell may not be mounted yet, and its overlay would be
 * under the modal) and draws the drop target inside itself.
 */
import { useEffect, useState } from "react";

const ACCEPTED = /\.(stl|3mf|obj|gcode|gco|g|bgcode)$/i;

/**
 * True while a file is being dragged over the window. Dropping anywhere opens it.
 * `exclusive` listens in the capture phase and stops the drag there, so a handler
 * mounted later (the shell's, under the welcome splash) never sees it.
 */
export function useFileDrop(onFile: (file: File) => void, { exclusive = false }: { exclusive?: boolean } = {}): boolean {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let depth = 0;
    const carriesFiles = (e: DragEvent): boolean => {
      const files = e.dataTransfer?.types.includes("Files") === true;
      if (files && exclusive) e.stopImmediatePropagation();
      return files;
    };
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (carriesFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      const file = files.find((f) => ACCEPTED.test(f.name)) ?? files[0];
      if (file !== undefined) onFile(file);
    };
    window.addEventListener("dragenter", enter, exclusive);
    window.addEventListener("dragover", over, exclusive);
    window.addEventListener("dragleave", leave, exclusive);
    window.addEventListener("drop", drop, exclusive);
    return () => {
      window.removeEventListener("dragenter", enter, exclusive);
      window.removeEventListener("dragover", over, exclusive);
      window.removeEventListener("dragleave", leave, exclusive);
      window.removeEventListener("drop", drop, exclusive);
    };
  }, [onFile, exclusive]);

  return dragging;
}
