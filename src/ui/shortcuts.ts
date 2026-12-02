import { useEffect } from "react";
import type { Booth } from "../booth";
import { stepHistory } from "./history-note";
import type { Ui } from "./store";

/**
 * Ctrl+Z (Command+Z on a Mac) undoes, Ctrl+Shift+Z and Ctrl+Y redo. In a text
 * field the browser's own undo wins while the field holds typing not yet
 * applied, and in any field not marked `data-app-undo` (a name, a token):
 * there the keys belong to the text. While a dialog is open they do nothing.
 */
export function useUndoKeys(booth: Booth, ui: Ui): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
      // A dialog holds the page still: nothing behind it changes while it is open.
      if (document.querySelector("dialog[open]") !== null) return;
      const key = e.key.toLowerCase();
      const redo = (key === "z" && e.shiftKey) || (key === "y" && !e.shiftKey);
      const undo = key === "z" && !e.shiftKey;
      if (!undo && !redo) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.matches("input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]), textarea, [contenteditable]")) {
        if (!target.matches("[data-app-undo]") || target.matches("[data-editing]")) return;
      }
      e.preventDefault();
      stepHistory(booth, ui, redo ? "redo" : "undo");
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [booth, ui]);
}
