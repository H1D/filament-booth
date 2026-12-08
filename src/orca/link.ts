/**
 * link.ts: the booth inside OrcaSlicer. The Filament booth plugin (packages/orca-plugin) adds a Photo
 * tab to OrcaSlicer's window and opens the booth in it. OrcaSlicer gives the tab's page `window.orca`,
 * whose messages reach the plugin. The plugin never slices: OrcaSlicer slices, the plugin hands the
 * booth the G-code it just wrote, and saves photos, which the tab cannot download.
 *
 * plugin → booth  {type: "state", phase: "none" | "slicing" | "ready" | "stale", gcode?: SlicedGcode}
 *                 {type: "chunk", id, seq, text | base64, last}  the G-code, about 1 MB a message
 *                                                            (base64 for binary G-code)
 *                 {type: "fetch-failed", id, message}
 *                 {type: "saved", id, path} | {type: "save-failed", id, message}
 *                 {type: "revealed", id} | {type: "reveal-failed", id, message}
 * booth → plugin  {type: "hello", protocol}                   again each second until a state comes
 *                 {type: "fetch", id}
 *                 {type: "save", id, name, seq, data, last}  data is base64, about 1 MB a message
 *                 {type: "reveal", id, path}                 show a saved photo in Finder / Explorer
 */
import { FILAMENT_PRESET_IDS, type FilamentPresetId } from "../document";
import { applyFilamentPreset, type Edit } from "../edits";
import { Store } from "../ui/store";

export const ORCA_PROTOCOL = 1;

/** The booth filament for one from OrcaSlicer: the nearest preset, in the G-code's colour. */
export function filamentEdit(filament: OrcaFilament): Edit {
  return (draft) => {
    const preset = (FILAMENT_PRESET_IDS as readonly string[]).includes(filament.preset) ? filament.preset as FilamentPresetId : "pla-basic";
    applyFilamentPreset(preset)(draft);
    if (filament.colour !== undefined && /^#[0-9a-f]{6}$/i.test(filament.colour)) draft.filament.recipe.colorHex = filament.colour.toLowerCase();
  };
}

/** What OrcaSlicer puts on the tab's page (resources: PluginPages.cpp, PLUGIN_PAGE_BRIDGE_JS). */
export interface OrcaBridge {
  postMessage(data: unknown): void;
  onMessage(handler: (data: unknown) => void): void;
}

/** The filament the G-code prints with, as the plugin read it from the G-code's own settings. */
export interface OrcaFilament {
  /** A booth filament preset id: pla-basic, pla-matte, pla-silk, petg-basic. */
  readonly preset: string;
  /** #rrggbb, when the G-code names a colour. */
  readonly colour?: string;
  readonly name?: string;
}

/** The G-code of the last slice, as the plugin offers it. `id` changes with every slice. */
export interface SlicedGcode {
  readonly id: string;
  /** The project or object name, without an extension. */
  readonly name: string;
  readonly bytes: number;
  /** Binary G-code (.bgcode), sent as base64. */
  readonly binary?: boolean;
  readonly filament?: OrcaFilament;
}

/**
 * connecting: no word from the plugin yet. none: nothing sliced yet. slicing: OrcaSlicer is slicing.
 * receiving: the G-code is on its way. ready: the slice is open. stale: the plate changed after the
 * slice on show. failed: the G-code could not be had.
 */
export type OrcaPhase = "connecting" | "none" | "slicing" | "receiving" | "ready" | "stale" | "failed";

export interface OrcaStatus {
  readonly phase: OrcaPhase;
  /** The slice on show or on its way. */
  readonly name: string | null;
  /** Why it failed, as a sentence. */
  readonly message: string | null;
}

export interface OrcaLinkDeps {
  /** Opens the G-code as a dropped file is opened; keeps the camera when the same project is sliced again. */
  open(file: File, options: { readonly keepCamera: boolean }): Promise<void>;
  /** Sets the booth's filament to the one the G-code prints with. */
  applyFilament(filament: OrcaFilament): void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
}

/** The bridge OrcaSlicer gives a plugin tab's page, or null outside OrcaSlicer. */
export function findOrcaBridge(win: { readonly orca?: unknown; readonly top?: unknown; readonly self?: unknown }): OrcaBridge | null {
  const orca = win.orca as Partial<OrcaBridge> | undefined;
  if (win.top !== win.self || orca === undefined || orca === null) return null;
  return typeof orca.postMessage === "function" && typeof orca.onMessage === "function" ? orca as OrcaBridge : null;
}

/**
 * OrcaSlicer styles every page its plugin tabs load: buttons in its accent colour, its own inputs and
 * scrollbars, its colour scheme (WebViewHostDialog.cpp, orca-plugin-defaults and orca-host-theme-vars).
 * The booth has its own, so it takes those out, now and whenever OrcaSlicer puts them back.
 */
export function dropHostStyles(doc: Document): void {
  const drop = () => { for (const id of ["orca-plugin-defaults", "orca-host-theme-vars"]) doc.getElementById(id)?.remove(); };
  drop();
  // They go into <head> or, before there is one, the root element: those two are watched, not the app.
  const watch = new MutationObserver(drop);
  watch.observe(doc.documentElement, { childList: true });
  if (doc.head !== null) watch.observe(doc.head, { childList: true });
}

const SAVE_CHUNK = 768 * 1024; // bytes; base64 makes about 1 MB of it
const SAVE_TIMEOUT_MS = 60_000;

type Message = Record<string, unknown>;
const isMessage = (data: unknown): data is Message => typeof data === "object" && data !== null && !Array.isArray(data);

function gcodeOf(raw: unknown): SlicedGcode | null {
  if (!isMessage(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const f = isMessage(raw.filament) && typeof raw.filament.preset === "string" ? raw.filament : null;
  const filament: OrcaFilament | undefined = f === null ? undefined : {
    preset: f.preset as string,
    ...(typeof f.colour === "string" ? { colour: f.colour } : {}),
    ...(typeof f.name === "string" ? { name: f.name } : {}),
  };
  return {
    id: raw.id, name: raw.name, bytes: typeof raw.bytes === "number" ? raw.bytes : 0,
    ...(raw.binary === true ? { binary: true } : {}), ...(filament ? { filament } : {}),
  };
}

function base64Of(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export class OrcaLink {
  readonly status = new Store<OrcaStatus>({ phase: "connecting", name: null, message: null });
  readonly #bridge: OrcaBridge;
  readonly #deps: OrcaLinkDeps;
  #hello: unknown = null;
  /** The slice being received: its id and the text so far, in order. */
  #incoming: { gcode: SlicedGcode; parts: (string | Uint8Array<ArrayBuffer>)[] } | null = null;
  /** The slice on show (or opening). */
  #shown: SlicedGcode | null = null;
  /** The filament last set from OrcaSlicer: a later slice with the same one leaves the person's own changes alone. */
  #filamentKey: string | null = null;
  /** Saves and reveals waiting for the plugin's answer, by id. */
  #pending = new Map<string, { resolve: (path: string) => void; reject: (e: Error) => void }>();
  #nextId = 0;

  constructor(bridge: OrcaBridge, deps: OrcaLinkDeps) {
    this.#bridge = bridge;
    this.#deps = deps;
  }

  /** Listens to the plugin and says hello until it answers. */
  start(): void {
    this.#bridge.onMessage((data) => { this.#receive(data); });
    const hello = () => { this.#bridge.postMessage({ type: "hello", protocol: ORCA_PROTOCOL }); };
    hello();
    this.#hello = (this.#deps.setInterval ?? setInterval)(hello, 1000);
  }

  /**
   * Saves a file through the plugin, which writes it to the Pictures folder (the tab cannot download).
   * Resolves with the path it was written to.
   */
  save(name: string, blob: Blob): Promise<string> {
    const id = `save-${++this.#nextId}`;
    return new Promise<string>((resolve, reject) => {
      this.#wait(id, resolve, reject);
      void blob.arrayBuffer().then((buffer) => {
        const bytes = new Uint8Array(buffer);
        const count = Math.max(1, Math.ceil(bytes.length / SAVE_CHUNK));
        for (let seq = 0; seq < count; seq++) {
          const data = base64Of(bytes.subarray(seq * SAVE_CHUNK, (seq + 1) * SAVE_CHUNK));
          this.#bridge.postMessage({ type: "save", id, name, seq, data, last: seq === count - 1 });
        }
      }, (e: unknown) => {
        if (this.#pending.delete(id)) reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  /** Shows a photo the plugin saved in the file manager, selected: Finder, Explorer, or its folder on Linux. */
  reveal(path: string): Promise<void> {
    const id = `reveal-${++this.#nextId}`;
    return new Promise<void>((resolve, reject) => {
      this.#wait(id, () => { resolve(); }, reject);
      this.#bridge.postMessage({ type: "reveal", id, path });
    });
  }

  #wait(id: string, resolve: (path: string) => void, reject: (e: Error) => void): void {
    this.#pending.set(id, { resolve, reject });
    (this.#deps.setTimeout ?? setTimeout)(() => {
      if (this.#pending.delete(id)) reject(new Error("OrcaSlicer did not answer"));
    }, SAVE_TIMEOUT_MS);
  }

  #set(phase: OrcaPhase, name: string | null, message: string | null = null): void {
    this.status.set({ phase, name, message });
  }

  #receive(data: unknown): void {
    if (!isMessage(data)) return;
    switch (data.type) {
      case "state": this.#state(data); break;
      case "chunk": this.#chunk(data); break;
      case "fetch-failed":
        if (this.#incoming !== null && data.id === this.#incoming.gcode.id) {
          const { name } = this.#incoming.gcode;
          this.#incoming = null;
          this.#set("failed", name, typeof data.message === "string" ? data.message : null);
        }
        break;
      case "saved":
      case "save-failed":
      case "revealed":
      case "reveal-failed": {
        const pending = typeof data.id === "string" ? this.#pending.get(data.id) : undefined;
        if (pending === undefined) break;
        this.#pending.delete(data.id as string);
        if (data.type === "saved" && typeof data.path === "string") pending.resolve(data.path);
        else if (data.type === "revealed") pending.resolve("");
        else pending.reject(new Error(typeof data.message === "string" ? data.message
          : data.type === "save-failed" ? "the photo was not saved" : "the file manager did not open"));
        break;
      }
    }
  }

  #state(data: Message): void {
    if (this.#hello !== null) {
      const stop = this.#deps.clearInterval ?? ((h: unknown) => { clearInterval(h as ReturnType<typeof setInterval>); });
      stop(this.#hello);
      this.#hello = null;
    }
    const gcode = gcodeOf(data.gcode);
    const shownName = this.#shown?.name ?? null;
    switch (data.phase) {
      case "slicing":
        this.#set("slicing", shownName);
        return;
      case "stale":
        this.#set("stale", shownName);
        return;
      case "ready":
        if (gcode === null) break;
        if (gcode.id === this.#shown?.id) {
          this.#set("ready", gcode.name);
        } else if (gcode.id !== this.#incoming?.gcode.id) {
          this.#incoming = { gcode, parts: [] };
          this.#set("receiving", gcode.name);
          this.#bridge.postMessage({ type: "fetch", id: gcode.id });
        }
        return;
    }
    this.#set(this.#shown === null ? "none" : "stale", shownName);
  }

  #chunk(data: Message): void {
    const incoming = this.#incoming;
    if (incoming === null || data.id !== incoming.gcode.id || data.seq !== incoming.parts.length) return;
    if (typeof data.text === "string") incoming.parts.push(data.text);
    else if (typeof data.base64 === "string") incoming.parts.push(Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0)));
    else return;
    if (data.last !== true) return;
    this.#incoming = null;
    const { gcode } = incoming;
    const keepCamera = this.#shown !== null && this.#shown.name === gcode.name;
    this.#shown = gcode;
    if (gcode.filament !== undefined) {
      const key = `${gcode.filament.preset} ${gcode.filament.colour ?? ""}`;
      if (key !== this.#filamentKey) {
        this.#filamentKey = key;
        this.#deps.applyFilament(gcode.filament);
      }
    }
    const file = new File(incoming.parts, `${gcode.name}.${gcode.binary === true ? "bgcode" : "gcode"}`, gcode.binary === true ? {} : { type: "text/plain" });
    this.#deps.open(file, { keepCamera }).then(
      () => { if (this.#shown === gcode) this.#set("ready", gcode.name); },
      (e: unknown) => { if (this.#shown === gcode) this.#set("failed", gcode.name, e instanceof Error ? e.message : String(e)); },
    );
  }
}
