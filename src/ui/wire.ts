/**
 * wire.ts: the connections between Booth, the viewport and the UI store.
 * main.tsx uses them with the real parts and dev/panels.tsx with stand-ins,
 * so the page the tests drive is wired the way the app is.
 */
import { AgentControl } from "../agent/agent";
import { AgentHost, jpegThumbnail } from "../agent/host";
import { BOOTH_URL } from "../agent/protocol";
import { PythonRuntime, pythonUnavailable } from "../agent/python";
import type { Booth } from "../booth";
import { m } from "../document";
import { focusAt } from "../edits";
import { develop } from "../develop";
import { cyclesEngine, type CyclesEngineOptions } from "../photo/cycles";
import { PhotoDesk, type PhotoTools } from "../photo/photo";
import { rasterEngine } from "../photo/raster";
import { webgpuEngine, type WebGpuEngineOptions } from "../photo/webgpu";
import type { BeadMesh, LoadedPrint } from "../print";
import type { Viewport, ViewportEvents } from "../viewport/viewport";
import type { Scene } from "../scene";
import { setTimer, type Schedule } from "../schedule";
import { encodeShareUrl } from "../share";
import type { PhotoSession } from "./photo-session";
import type { Ui } from "./store";

/** What the app asks of a viewport. The real Viewport and the stand-in both have it. */
export interface ViewportLike {
  show(scene: Scene): void;
  setFocusTool(active: boolean): void;
  /** The cheaper mesh of the part on show, for moving frames on a slow GPU. */
  setLiteMesh(mesh: BeadMesh | null): void;
}

/**
 * The photo desk: WebGPU path tracer first, then Cycles, then the raster engine
 * on the live preview's renderer. Without a preview there is no raster engine,
 * so a machine that cannot run WebGPU or Cycles gets a failed photo that says why.
 */
export function photoDesk(viewport: Pick<Viewport, "accumulate"> | null, tools?: PhotoTools, cycles?: CyclesEngineOptions, webgpu?: WebGpuEngineOptions): PhotoDesk {
  return new PhotoDesk(viewport === null ? [webgpuEngine(webgpu), cyclesEngine(cycles)] : [webgpuEngine(webgpu), cyclesEngine(cycles), rasterEngine(viewport)], tools);
}

/**
 * Agent control over the real parts: the host that interprets bpy against the
 * booth, the Python worker, and the switch. The preview port is the raster
 * engine on the live preview, and null where the page has none. Nothing starts
 * until the user turns the switch on.
 */
export function agentControl(
  parts: {
    readonly booth: Booth;
    readonly photos: PhotoSession;
    readonly viewport: Pick<Viewport, "accumulate"> | null;
    readonly storage: Pick<Storage, "getItem" | "setItem">;
  },
): AgentControl {
  const { booth, photos, viewport, storage } = parts;
  const shareUrl = (partUrl?: string | null): Promise<string> => {
    const base = typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:")
      ? `${location.origin}${location.pathname}`
      : BOOTH_URL;
    const meta = booth.partMeta;
    const part = partUrl ? { ...(meta ?? {}), url: partUrl } : meta;
    return encodeShareUrl(base, booth.doc, part);
  };
  const host = new AgentHost({
    booth, photos, develop, thumbnail: jpegThumbnail,
    raster: viewport === null ? null : rasterEngine(viewport),
    shareUrl,
  });
  const runtime = new PythonRuntime(host, () => new Worker(new URL("../agent/py-worker.ts", import.meta.url), { type: "module" }));
  return new AgentControl({
    storage, runtime, unavailable: pythonUnavailable, pageId: crypto.randomUUID(),
    shareUrl: () => shareUrl(),
  });
}

/**
 * Keeps the photos Download all saves in step with the booth: a different part
 * (an open or a re-slice) drops them all, since they show a part that is no
 * longer there. A removed scene keeps its photo, so undoing the removal brings
 * both back; the panel only lists scenes that exist. A removed scene waiting in
 * the Render all queue leaves the queue.
 */
export function connectPhotos(booth: Booth, photos: PhotoSession): () => void {
  let part = booth.scene.part?.mesh;
  return booth.subscribe(() => {
    const now = booth.scene.part?.mesh;
    if (now !== part) photos.keepScenePhotos([]);
    part = now;
    photos.keepQueued(booth.scenes.map((s) => s.id));
  });
}

/** How long the scene must stay unchanged before an edit gets a head start. A new part gets one at once. */
export const PREPARE_AFTER_MS = 1000;

/** Calls `fn` whenever the page becomes visible again; returns the function that stops listening. */
export type OnVisible = (fn: () => void) => () => void;

const pageVisible: OnVisible = (fn) => {
  if (typeof document === "undefined") return () => {};
  const listener = () => { if (document.visibilityState === "visible") fn(); };
  document.addEventListener("visibilitychange", listener);
  return () => { document.removeEventListener("visibilitychange", listener); };
};

/**
 * Warms the photo engine (PhotoDesk.warm) when a part starts loading, and gives the next photo a
 * head start (PhotoDesk.prepare): at once when a part is ready, and again
 * PREPARE_AFTER_MS after the last edit, which costs nothing while the engine still holds what the
 * scene needs and rebuilds it once that was let go. Stops that work when the part changes or a
 * reslice starts, and asks again (as `returning`) when a hidden tab comes back. Returns the function that disconnects it.
 */
export function connectPhotoPrepare(booth: Pick<Booth, "subscribe" | "scene" | "print">, desk: Pick<PhotoDesk, "prepare" | "warm">, schedule: Schedule = setTimer, onVisible: OnVisible = pageVisible): () => void {
  let current: { readonly mesh: unknown; readonly controller: AbortController } | null = null;
  const ask = (signal: AbortSignal) => { desk.prepare(booth.scene, signal); };
  let cancelTimer: (() => void) | null = null;
  let warmed = false;
  const check = () => {
    cancelTimer?.();
    cancelTimer = null;
    // A part on its way: the device and pipelines compile while it is read, sliced and swept.
    if (booth.print.status === "loading" && !warmed) {
      warmed = true;
      desk.warm();
    }
    if (booth.print.status !== "loading") warmed = false;
    const part = booth.scene.part;
    const ready = part !== null && booth.print.status === "ready";
    if (current !== null && (!ready || current.mesh !== part.mesh)) {
      current.controller.abort("the part changed");
      current = null;
    }
    if (!ready) return;
    if (current === null) {
      current = { mesh: part.mesh, controller: new AbortController() };
      ask(current.controller.signal);
      return;
    }
    const signal = current.controller.signal;
    cancelTimer = schedule(() => {
      cancelTimer = null;
      if (!signal.aborted) ask(signal);
    }, PREPARE_AFTER_MS);
  };
  check();
  const stop = booth.subscribe(check);
  // A hidden tab lets the engine's work go at once. Coming back asks for it again; the engine builds
  // only what a visible tab would still hold, as it knows its own clock (photos restart it too).
  const stopVisible = onVisible(() => {
    if (current !== null && !current.controller.signal.aborted) desk.prepare(booth.scene, current.controller.signal, true);
  });
  return () => { stop(); stopVisible(); cancelTimer?.(); current?.controller.abort("disconnected"); };
}

/** Orbiting and focus picks become document edits. A pick ends the focus tool, so the next click orbits again. */
export function viewportEvents(booth: Booth, ui: Ui): ViewportEvents {
  return {
    onCameraEdited: (camera) => {
      booth.continuous(() => { booth.update((draft) => { Object.assign(draft.camera, camera); }); });
    },
    onFocusPicked: (point) => {
      booth.update(focusAt([m(point[0]), m(point[1]), m(point[2])]));
      ui.setFocusTool(false);
    },
    onPreviewPending: (pending) => { ui.setPreviewPending(pending); },
    onStatus: (text) => { ui.setViewportStatus(text); },
  };
}

/**
 * Keeps a viewport showing the booth's scene, the lite mesh of the part on
 * show and the focus tool. Returns the function that disconnects it.
 */
export function connectViewport(booth: Booth, ui: Ui, viewport: ViewportLike): () => void {
  let liteAskedFor: LoadedPrint | null = null;
  const show = () => {
    const scene = booth.scene;
    viewport.show(scene);
    const p = booth.print;
    const loaded = p.status === "ready" || p.status === "error" ? p.loaded : null;
    if (loaded === null || loaded === liteAskedFor || loaded.mesh !== scene.part?.mesh) return;
    liteAskedFor = loaded;
    // A failed or superseded lite build costs only smooth motion on a slow GPU: the full mesh moves instead.
    loaded.liteMesh().then((lite) => { if (booth.scene.part?.mesh === loaded.mesh) viewport.setLiteMesh(lite); }, () => {});
  };
  show();
  viewport.setFocusTool(ui.state.get().focusTool);
  let focusTool = ui.state.get().focusTool;
  const stopBooth = booth.subscribe(show);
  const stopUi = ui.state.subscribe(() => {
    const next = ui.state.get().focusTool;
    if (next === focusTool) return;
    focusTool = next;
    viewport.setFocusTool(next);
  });
  return () => { stopBooth(); stopUi(); };
}
