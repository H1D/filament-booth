import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentControl } from "./agent/agent";
import { parsePairingHash } from "./agent/protocol";
import App from "./App";
import { Booth } from "./booth";
import { BREP_KEY, openPart } from "./brep";
import "./index.css";
import { startOffline } from "./offline/register";
import { OrcaLink, dropHostStyles, filamentEdit, findOrcaBridge } from "./orca/link";
import { createBrowserPartCache } from "./part-cache";
import type { RenderStats } from "./photo/cycles-worker";
import { PrintPipeline } from "./print";
import { decodeShareHash, encodeShareHash, isDefaultDocument, isShareHash } from "./share";
import { PhotoSession } from "./ui/photo-session";
import { Ui } from "./ui/store";
import { Welcome } from "./ui/Welcome";
import { markWelcomed, shouldWelcome } from "./ui/welcome-state";
import { agentControl, connectPhotoPrepare, connectPhotos, connectViewport, photoDesk, viewportEvents } from "./ui/wire";
import { Viewport } from "./viewport/viewport";

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");

const ui = new Ui();
// In OrcaSlicer's Photo tab the page has `window.orca`: the slices come from there.
const orcaBridge = findOrcaBridge(window as unknown as { orca?: unknown; top?: unknown; self?: unknown });
if (orcaBridge !== null) dropHostStyles(document);
const canvas = document.createElement("canvas");

const fromBrep = location.hash === "#brepdesk";
const partCache = createBrowserPartCache();
const booth = new Booth({
  storage: localStorage,
  partCache,
  print: new PrintPipeline(() => new Worker(new URL("./print/worker.ts", import.meta.url), { type: "module" })),
  takePhoto: (scene, partName) => desk.take(scene, partName),
});
// The welcome splash goes up before the preview starts, in a root of its own, and is gone for good once closed.
function showWelcome(): HTMLElement | null {
  let storage: Storage | null = null;
  try { storage = localStorage; } catch { /* blocked site data */ }
  if (fromBrep || orcaBridge !== null || !shouldWelcome({ storage, search: location.search, automated: navigator.webdriver })) return null;
  const slot = document.createElement("div");
  document.body.append(slot);
  const welcomeRoot = createRoot(slot);
  // Committed now, not on React's schedule: the preview's start below can hold the main thread for seconds.
  flushSync(() => { welcomeRoot.render(
    <StrictMode>
      <Welcome booth={booth} onClose={() => {
        markWelcomed(storage);
        welcomeRoot.unmount();
        slot.remove();
      }} />
    </StrictMode>,
  ); });
  return slot;
}

const photos = new PhotoSession((sceneId) => booth.takePhoto(sceneId), undefined, () => booth.activeSceneId);
connectPhotos(booth, photos);

async function startViewport(): Promise<Viewport | null> {
  try {
    return await Viewport.create(canvas, viewportEvents(booth, ui));
  } catch (e) {
    ui.setNotice(`The preview could not start. ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

// GPU startup can block the main thread. Let the welcome photo or Orca's
// inline loader paint first. Bound the wait because hidden tabs get no frames.
const welcomeSlot = showWelcome();
if (welcomeSlot !== null || orcaBridge !== null) {
  const photo = welcomeSlot?.querySelector("img");
  const painted = (photo?.decode() ?? Promise.resolve()).then(() => new Promise((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(resolve); }); }));
  await Promise.race([painted.catch(() => {}), new Promise((resolve) => { setTimeout(resolve, 400); })]);
}

// The raster engine renders on the preview's renderer, so the desk is built once the preview exists.
// Nothing can press PHOTO before the render below, so `desk` is set by then.
const viewport = await startViewport();
const cyclesStats: RenderStats[] = [];
const desk = photoDesk(viewport, undefined, import.meta.env.DEV ? { onStats: (s) => { cyclesStats.push(s); } } : {});
if (viewport !== null) connectViewport(booth, ui, viewport);
connectPhotoPrepare(booth, desk);

const agent = agentControl({ booth, photos, viewport, storage: localStorage });

// A pairing link fills the port and token and opens the Agent section. The user's own click on the switch is the opt-in.
const pairing = parsePairingHash(location.hash);
if (pairing !== null) {
  agent.pair(pairing.port, pairing.token);
  history.replaceState(null, "", `${location.pathname}${location.search}`);
  ui.revealAgent();
}

let applyingHash = false;
async function applyShareFromLocation(): Promise<void> {
  if (!isShareHash(location.hash)) return;
  applyingHash = true;
  try {
    const state = await decodeShareHash(location.hash);
    if (state === null) return;
    const outcome = await booth.loadShared(state);
    if (outcome.partStatus === "missing") {
      ui.setMissingPart({
        name: outcome.missingName ?? null,
        ...(outcome.error === undefined ? {} : { error: outcome.error }),
      });
      ui.setNotice(null);
    } else {
      ui.setMissingPart(null);
      ui.setNotice(null);
    }
  } catch (e) {
    ui.setMissingPart(null);
    ui.setNotice(`Could not open the shared link. ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    applyingHash = false;
  }
}

await applyShareFromLocation();
window.addEventListener("hashchange", () => { void applyShareFromLocation(); });

// Installable, and working offline after one visit; an installed booth opens the files it is handed.
startOffline({ production: import.meta.env.PROD, navigator, window, open: (file) => { void booth.open(file); } });

// In OrcaSlicer: every slice opens here, in the filament it prints with, and photos save through the plugin.
const orca = orcaBridge === null ? null : new OrcaLink(orcaBridge, {
  open: (file, options) => booth.open(file, { ...options, fromOrca: true }),
  applyFilament: (filament) => { booth.update(filamentEdit(filament)); },
});
orca?.start();

// Auto-dismiss the "please drop XXX.stl" popup as soon as the user opens a file.
let lastPrint = booth.print;
booth.subscribe(() => {
  if (booth.print !== lastPrint) {
    lastPrint = booth.print;
    if (ui.state.get().missingPart !== null && (booth.print.status === "loading" || booth.print.status === "ready")) {
      ui.setMissingPart(null);
    }
  }
});

// Keep the URL hash synced with the live setup (debounced) so the address bar is always shareable.
let hashTimer: ReturnType<typeof setTimeout> | null = null;
let lastDoc = booth.doc;
let lastPartKey = JSON.stringify(booth.partMeta);
const scheduleHashSync = () => {
  if (applyingHash) return;
  const doc = booth.doc;
  const partMeta = booth.partMeta;
  const partKey = JSON.stringify(partMeta);
  if (doc === lastDoc && partKey === lastPartKey) return;
  lastDoc = doc;
  lastPartKey = partKey;
  if (hashTimer !== null) clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    hashTimer = null;
    if (applyingHash) return;
    if (isDefaultDocument(booth.doc) && booth.partMeta === null) {
      if (isShareHash(location.hash)) history.replaceState(null, "", `${location.pathname}${location.search}`);
      return;
    }
    void encodeShareHash(booth.doc, booth.partMeta).then((hash) => {
      if (!applyingHash && location.hash !== hash) history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
    }, () => {});
  }, 500);
};
booth.subscribe(scheduleHashSync);

declare global {
  interface Window {
    /** Development builds only: the live parts, for tools/e2e/drive.ts to read state and measure. */
    boothDev?: {
      readonly booth: Booth; readonly viewport: Viewport | null; readonly ui: Ui; readonly photos: PhotoSession; readonly agent: AgentControl;
      /** One entry per finished Cycles render. */
      readonly cyclesStats: readonly RenderStats[];
    };
  }
}
if (import.meta.env.DEV) window.boothDev = { booth, viewport, ui, photos, agent, cyclesStats };

createRoot(root).render(
  <StrictMode>
    <App host={{ booth, ui, photos, agent, orca }} canvas={canvas} />
  </StrictMode>,
);

if (fromBrep) {
  history.replaceState(null, "", "/");
  try {
    const transfer = sessionStorage.getItem(BREP_KEY);
    sessionStorage.removeItem(BREP_KEY);
    await openPart(booth, partCache, transfer);
  } catch (e) {
    ui.setNotice(e instanceof Error ? e.message : "Could not open the model from BrepDesk.");
  }
}

// Saving is debounced, so a closing tab writes what is pending.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") booth.flush();
});
