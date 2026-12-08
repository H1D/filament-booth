/**
 * hooks.ts: how components reach Booth. Every read is a useSyncExternalStore
 * on Booth or on a UI store, so a component never holds its own copy of a
 * document value. Every write goes through `useEdit`, which keeps a refused
 * edit from escaping as an exception.
 */
import { createContext, use, useCallback, useSyncExternalStore } from "react";
import type { AgentControl, AgentState } from "../agent/agent";
import type { Booth, SceneEntry } from "../booth";
import { DocumentError, type BoothDocument } from "../document";
import type { Edit } from "../edits";
import type { PrintState } from "../print";
import type { Scene } from "../scene";
import type { OrcaLink, OrcaStatus } from "../orca/link";
import type { PhotoSession, SessionState } from "./photo-session";
import { Store, type Ui, type UiState } from "./store";

export interface Host {
  readonly booth: Booth;
  readonly ui: Ui;
  readonly photos: PhotoSession;
  readonly agent: AgentControl;
  /** Set when the booth runs in OrcaSlicer's Photo tab: the slices come from there, photos save through it. */
  readonly orca: OrcaLink | null;
}

const NO_ORCA: Store<OrcaStatus | null> = new Store<OrcaStatus | null>(null);

/** Where the booth stands with OrcaSlicer, or null outside it. */
export function useOrca(): OrcaStatus | null {
  const { orca } = useHost();
  return useStore<OrcaStatus | null>(orca?.status ?? NO_ORCA);
}

export const HostContext = createContext<Host | null>(null);

export function useHost(): Host {
  const host = use(HostContext);
  if (host === null) throw new Error("useHost needs a HostProvider above it");
  return host;
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get);
}

export function useDoc(): Readonly<BoothDocument> {
  const { booth } = useHost();
  return useSyncExternalStore(booth.subscribe, () => booth.doc);
}

export function usePrint(): PrintState {
  const { booth } = useHost();
  return useSyncExternalStore(booth.subscribe, () => booth.print);
}

export function useScene(): Scene {
  const { booth } = useHost();
  return useSyncExternalStore(booth.subscribe, () => booth.scene);
}

/** Every scene, and the one on show. */
export function useScenes(): { scenes: readonly SceneEntry[]; activeId: string } {
  const { booth } = useHost();
  const scenes = useSyncExternalStore(booth.subscribe, () => booth.scenes);
  const activeId = useSyncExternalStore(booth.subscribe, () => booth.activeSceneId);
  return { scenes, activeId };
}

export function useLookModified(): boolean {
  const { booth } = useHost();
  return useSyncExternalStore(booth.subscribe, () => booth.lookModified);
}

export function useFilamentModified(): boolean {
  const { booth } = useHost();
  return useSyncExternalStore(booth.subscribe, () => booth.filamentModified);
}

export function useUi(): UiState {
  return useStore(useHost().ui.state);
}

export function useAgent(): AgentState {
  return useStore(useHost().agent.state);
}

export function usePhotoSession(): SessionState {
  return useStore(useHost().photos.state);
}

/**
 * A refusal in plain words, as a sentence. A document error names its setting
 * by the last part of its path in words ("camera.fStop" is "F stop"), not by
 * the path itself.
 */
export function describeError(e: unknown): string {
  let t: string;
  if (e instanceof DocumentError) {
    const leaf = e.path.split(".").pop() ?? e.path;
    const words = leaf.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\[\d+\]/g, "").toLowerCase();
    t = `${words.charAt(0).toUpperCase()}${words.slice(1)}: ${e.message.replace(`${e.path}: `, "").trim()}`;
  } else {
    const raw = (e instanceof Error ? e.message : String(e)).trim();
    t = raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Applies an edit. A refusal lands in the status line and the document stays as it was. */
export function useEdit(): (edit: Edit) => void {
  const { booth, ui } = useHost();
  return useCallback((edit: Edit) => {
    try {
      booth.update(edit);
      if (ui.state.get().notice !== null) ui.setNotice(null);
    } catch (e) {
      ui.setNotice(describeError(e));
    }
  }, [booth, ui]);
}

/** Runs an action that can throw on user input (an import, a photo) and reports the failure the same way. */
export function useAttempt(): (action: () => void) => void {
  const { ui } = useHost();
  return useCallback((action: () => void) => {
    try {
      action();
      if (ui.state.get().notice !== null) ui.setNotice(null);
    } catch (e) {
      ui.setNotice(describeError(e));
    }
  }, [ui]);
}

/** Whether undo and redo have anything to do. */
export function useHistory(): { canUndo: boolean; canRedo: boolean } {
  const { booth } = useHost();
  const canUndo = useSyncExternalStore(booth.subscribe, () => booth.canUndo);
  const canRedo = useSyncExternalStore(booth.subscribe, () => booth.canRedo);
  return { canUndo, canRedo };
}

/** The scene on show, for typing that must not carry over to another scene with the same value. */
export const SceneKeyContext = createContext("");
