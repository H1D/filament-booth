/**
 * store.ts: the small observable that holds UI state which is not part of
 * the document: the focus tool, the viewport's status text, and a notice
 * for a rejected edit. It has the shape useSyncExternalStore wants, so a
 * component reads it without a copy.
 */
import type { PrintState } from "../print";

export class Store<T> {
  #value: T;
  readonly #listeners = new Set<() => void>();

  constructor(initial: T) {
    this.#value = initial;
  }

  readonly get = (): T => this.#value;

  readonly subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  };

  set(next: T): void {
    if (Object.is(next, this.#value)) return;
    this.#value = next;
    for (const fn of [...this.#listeners]) fn();
  }
}

export interface MissingSharedPart {
  readonly name: string | null;
  readonly error?: string;
}

export interface UiState {
  /** The next click on the part picks the focus point. */
  readonly focusTool: boolean;
  /** Frame rate, quality level and refining, as the viewport reports it. */
  readonly viewportStatus: string;
  /** A new mesh is loaded but the preview has yet to draw it. */
  readonly previewPending: boolean;
  /** The last edit the document refused, or a failure outside the document. Cleared by the next edit that lands. */
  readonly notice: string | null;
  /** The error state the user dismissed, compared by identity so the next error shows again. */
  readonly dismissedPrint: PrintState | null;
  /** A pairing link was opened, so the Agent section starts open and in view. */
  readonly showAgent: boolean;
  /** A shared link named a model file that was not in local cache: prompt the user to drop it. */
  readonly missingPart: MissingSharedPart | null;
  /** A short message about something just done that undo can take back, such as a removal. */
  readonly toast: Toast | null;
}

export interface Toast {
  readonly text: string;
  /**
   * Puts back exactly what the toast announced, as a new edit, so later edits
   * cannot get in the way. Null for a toast that only informs.
   */
  readonly restore: (() => void) | null;
  /** Where focus goes after Undo or Dismiss: selectors tried in order, the first that finds something wins; without one, back to where it came from. */
  readonly anchor: readonly string[] | null;
  /** Takes focus on Undo when it appears, even if focus is still somewhere: the control that acted is about to be taken away. */
  readonly take: boolean;
  /** Tells two toasts with the same words apart, so the newer one restarts the timer. */
  readonly id: number;
}

export class Ui {
  readonly state = new Store<UiState>({
    focusTool: false, viewportStatus: "", previewPending: false, notice: null, dismissedPrint: null, showAgent: false, missingPart: null, toast: null,
  });
  #toasts = 0;

  #patch(patch: Partial<UiState>): void {
    this.state.set({ ...this.state.get(), ...patch });
  }

  setFocusTool(active: boolean): void { this.#patch({ focusTool: active }); }
  setPreviewPending(pending: boolean): void { this.#patch({ previewPending: pending }); }
  setViewportStatus(text: string): void { this.#patch({ viewportStatus: text }); }
  setNotice(text: string | null): void { this.#patch({ notice: text }); }
  dismissPrintError(print: PrintState): void { this.#patch({ dismissedPrint: print }); }
  revealAgent(): void { this.#patch({ showAgent: true }); }
  setMissingPart(part: MissingSharedPart | null): void { this.#patch({ missingPart: part }); }
  toast(text: string, restore: (() => void) | null = null, { anchor = null, take = false }: { readonly anchor?: string | readonly string[] | null; readonly take?: boolean } = {}): void {
    this.#patch({ toast: { text, restore, anchor: typeof anchor === "string" ? [anchor] : anchor, take, id: ++this.#toasts } });
  }
  dismissToast(): void { this.#patch({ toast: null }); }
}
