/**
 * booth.ts: Booth owns the document and the print slot. It is the only
 * write path for either.
 *
 * After any change it compiles a new Scene and hands it to subscribers.
 * React panels and the viewport are subscribers. Persistence is one too.
 */
import {
  DEFAULT_GLOSS, DocumentError, defaultDocument, parseDocument,
  type BoothDocument, type SliceSettings,
} from "./document";
import { NO_PART_CACHE, partCacheKey, propCacheKey, type PartCache } from "./part-cache";
import type { PhotoRun } from "./photo/photo";
import { FILAMENT_PRESETS, LOOK_PRESETS } from "./presets";
import type { LoadedPrint, PrintSource, PrintState } from "./print";
import { setTimer, type Schedule } from "./schedule";
import { compileScene, framePart, stlPropGeometry, type PropGeometry, type Scene } from "./scene";
import type { SharePartMeta, ShareState } from "./share";
import { isBgcode } from "./print/bgcode";
import { stlFromObj, triangleSoup } from "./print/stl";
import { hasGcode, stlFrom3mf } from "./print/threemf";

/**
 * The part of PrintPipeline that Booth uses. The real pipeline satisfies it
 * structurally, and tests pass a fake that needs no worker.
 */
export interface PrintPort {
  open(src: PrintSource, settings: SliceSettings, onStage: (stage: string) => void): Promise<LoadedPrint>;
  reslice(settings: SliceSettings, onStage: (stage: string) => void): Promise<LoadedPrint>;
  dispose(): void;
}

export interface BoothDeps {
  /** Where the document is saved. Tests pass a Map-backed stub. */
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly print: PrintPort;
  /** Starts a photo for a scene. main.tsx wires PhotoDesk in here. */
  readonly takePhoto: (scene: Scene, partName: string) => PhotoRun;
  /** The debounce clock for re-slicing and saving. Defaults to setTimeout. */
  readonly schedule?: Schedule;
  /** Optional IndexedDB cache for big part and prop files referenced by shared links. */
  readonly partCache?: PartCache;
  /** The clock that groups a run of edits into one undo step. Defaults to Date.now. */
  readonly now?: () => number;
}

export const STORAGE_KEY = "booth.document";
/**
 * The scene list: names, order, which one is active, and the documents of the
 * scenes not on show. The active scene's document is under STORAGE_KEY, so
 * each document is stored once and a setup saved before scenes existed loads
 * as the only scene.
 */
export const SCENES_KEY = "booth.scenes";
/** The last part opened from a file: its name and content hash, so a reload can offer it again from the part cache. */
export const LAST_PART_KEY = "booth.lastPart";
const SCENE_NAME_MAX = 60;
const RESLICE_QUIET_MS = 300;
const SAVE_QUIET_MS = 500;
/**
 * Continuous edits (see `continuous`) to the same settings closer together than
 * this are one undo step: a slider drag, an orbit, typing a name.
 */
const UNDO_GROUP_MS = 1000;
const UNDO_DEPTH = 100;

/** Everything undo restores: every scene's document, the scene list and which one is on show. Never the part. */
interface Snapshot {
  readonly doc: BoothDocument;
  readonly scenes: readonly SceneEntry[];
  readonly activeId: string;
  readonly stored: ReadonlyMap<string, BoothDocument>;
}

type StlSource = Extract<PrintSource, { kind: "stl" }>;

/**
 * One scene: a whole setup of lights, camera, props and output for the open
 * part. Every scene shows the same part, so slicing is shared: the active
 * scene's slicing is the one in use, and a scene that becomes active takes it.
 */
export interface SceneEntry {
  readonly id: string;
  readonly name: string;
}

interface SavedScenes {
  readonly active: string;
  readonly scenes: readonly (SceneEntry & { readonly doc: BoothDocument | null })[];
}

export class Booth {
  readonly #deps: BoothDeps;
  readonly #schedule: Schedule;
  readonly #partCache: PartCache;
  #doc: BoothDocument;
  #print: PrintState = { status: "empty" };
  /** The part the scene is built from. It outlives a re-slice and an error: the last good part stays on show. */
  #shown: LoadedPrint | null = null;
  /** Set by loadShared() when a shared link names a part not yet in this browser, so dropping it keeps the link's exact camera. */
  #pendingSharedPart: SharePartMeta | null = null;
  #scene: Scene;
  #rev = 0;
  readonly #listeners = new Set<() => void>();
  /** Counts every open and re-slice. A result whose job number is no longer the latest is dropped. */
  #job = 0;
  /** The STL the pipeline holds and can re-slice. Null for G-code and while an open is in flight or has failed. */
  #stl: StlSource | null = null;
  #cancelReslice: (() => void) | null = null;
  /** Set while a save is pending. */
  #cancelSave: (() => void) | null = null;
  /** Opens and re-slices that have not settled yet. */
  #working = 0;
  readonly #idleWaiters = new Set<() => void>();
  /** Meshes imported as props this session, by id. The document names them and never holds their triangles. */
  readonly #propMeshes = new Map<string, PropGeometry & { readonly name: string }>();
  /** Every scene in order. A new array on every change, so a panel can compare it with ===. */
  #scenes: readonly SceneEntry[];
  #activeId: string;
  /** The documents of the scenes not on show. The active one is #doc. */
  readonly #stored = new Map<string, BoothDocument>();
  /** The scene list changed since the last save, so SCENES_KEY is written too. */
  #scenesDirty = false;
  /** Undo and redo stacks, newest last. */
  #past: Snapshot[] = [];
  #future: Snapshot[] = [];
  /** What the newest undo step changed and when, so the next continuous edit to the same settings joins it. */
  #group: { readonly paths: Set<string>; at: number } | null = null;
  /** Set while `continuous` runs. */
  #continuous = false;
  readonly #now: () => number;

  constructor(deps: BoothDeps) {
    this.#deps = deps;
    this.#schedule = deps.schedule ?? setTimer;
    this.#partCache = deps.partCache ?? NO_PART_CACHE;
    this.#now = deps.now ?? Date.now;
    this.#doc = freezeDeep(restore(deps.storage));
    const saved = restoreScenes(deps.storage);
    if (saved === null) {
      this.#scenes = Object.freeze([{ id: FIRST_SCENE_ID, name: "Scene 1" }]);
      this.#activeId = FIRST_SCENE_ID;
    } else {
      this.#scenes = Object.freeze(saved.scenes.map(({ id, name }) => ({ id, name })));
      this.#activeId = saved.active;
      for (const s of saved.scenes) if (s.doc !== null) this.#stored.set(s.id, freezeDeep(s.doc));
    }
    this.#scene = compileScene(this.#doc, null, this.#rev, undefined, this.#propMeshes);
  }

  get doc(): Readonly<BoothDocument> { return this.#doc; }
  /** Every scene, in the order the user made them. */
  get scenes(): readonly SceneEntry[] { return this.#scenes; }
  /** The scene on show: the one the document, the preview and every edit belong to. */
  get activeSceneId(): string { return this.#activeId; }
  get print(): PrintState { return this.#print; }

  /** The file opened last, from this or an earlier visit, or null. */
  get lastPart(): { readonly name: string; readonly hash: string } | null {
    try {
      const raw = this.#deps.storage.getItem(LAST_PART_KEY);
      if (raw === null) return null;
      const v: unknown = JSON.parse(raw);
      if (typeof v !== "object" || v === null || !("name" in v) || !("hash" in v) || typeof v.name !== "string" || typeof v.hash !== "string") return null;
      return { name: v.name, hash: v.hash };
    } catch {
      return null;
    }
  }

  /** The last part's file from the part cache, or null when it is not there (another browser, a cleared cache). */
  lastPartFile(): Promise<File | null> {
    const last = this.lastPart;
    return last === null ? Promise.resolve(null) : this.#partCache.get(partCacheKey(last.hash));
  }
  get scene(): Scene { return this.#scene; }

  /** The name of the part on show, without its print extension, or null with no part. */
  get partName(): string | null {
    return this.#shown === null ? null : partNameOf(this.#shown.source);
  }

  /** Identity of the open part for shareable links (file name + content hash prefix, or remote URL). */
  get partMeta(): SharePartMeta | null {
    if (this.#shown === null) return this.#pendingSharedPart;
    const src = this.#shown.source;
    if (src.kind === "bin") return { name: partNameOf(src), url: src.url };
    return { name: src.file.name, hash: src.fileHash.slice(0, 16) };
  }

  /**
   * Resolves with the print state once no open or re-slice is pending or
   * running, the 300 ms re-slice debounce and the job it starts included. A
   * photo waits for it, so a slicing edit made just before is in the picture.
   */
  whenIdle(): Promise<PrintState> {
    return new Promise((resolve) => {
      const check = (): void => {
        if (this.#working > 0 || this.#cancelReslice !== null || this.#print.status === "loading") return;
        this.#idleWaiters.delete(check);
        resolve(this.#print);
      };
      this.#idleWaiters.add(check);
      check();
    });
  }

  /**
   * The scene the document would compile to after `mutate`, without
   * committing it: nothing is saved, notified or re-sliced. An invalid result
   * throws a DocumentError as update does.
   */
  sceneWith(mutate: (draft: BoothDocument) => void): Scene {
    return compileScene(this.#revise(mutate), this.#shown, this.#rev, this.#scene, this.#propMeshes);
  }

  /**
   * Fires after any document or print change, with the scene already
   * recompiled. An arrow field, so `useSyncExternalStore(booth.subscribe, ...)`
   * works without binding.
   */
  readonly subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => { this.#listeners.delete(fn); };
  };

  /** Derived, never stored: the studio differs from the look it was copied from. */
  get lookModified(): boolean {
    const { lookBase, studio } = this.#doc;
    return lookBase !== null && !same(studio, LOOK_PRESETS[lookBase].studio);
  }

  /** Derived, never stored: the recipe or gloss differs from the preset it was copied from. */
  get filamentModified(): boolean {
    const { presetId, recipe, gloss } = this.#doc.filament;
    return presetId !== null && !(gloss === DEFAULT_GLOSS && same(recipe, FILAMENT_PRESETS[presetId].recipe));
  }

  /**
   * The one write path for settings. The mutator edits a draft: a panel's
   * own leaf change, or a named edit from edits.ts. Booth
   * validates ranges, keeps untouched sections identical by reference,
   * bumps its revision, recompiles and notifies. A change under
   * `draft.slicing` re-slices an STL after 300 ms.
   *
   * An invalid result throws a DocumentError naming the field, and the
   * document stays as it was.
   */
  update(mutate: (draft: BoothDocument) => void): void {
    const before = this.#doc;
    const after = this.#revise(mutate);
    if (after === before) return;
    this.#remember(changedPaths(before, after));
    this.#commit({ doc: after });
    if (after.slicing !== before.slicing) this.#scheduleReslice();
  }

  // ---- undo --------------------------------------------------------------------

  get canUndo(): boolean { return this.#past.length > 0; }

  /**
   * Runs edits that are one movement of the hand: a slider being dragged, the
   * view being orbited, a name being typed. Each joins the undo step before it
   * when that was the same movement on the same settings. Every other edit is
   * a step of its own, however soon it follows.
   */
  continuous(run: () => void): void {
    const was = this.#continuous;
    this.#continuous = true;
    try {
      run();
    } finally {
      this.#continuous = was;
    }
  }
  get canRedo(): boolean { return this.#future.length > 0; }

  /**
   * Steps back over the last edit: a setting, a run of edits to the same
   * settings (a drag), or a scene added, renamed or removed. Opening a part
   * starts the history afresh, since older cameras were framed on another part.
   */
  undo(): void {
    const to = this.#past.pop();
    if (to === undefined) return;
    this.#future.push(this.#snapshot());
    this.#group = null;
    this.#restore(to);
  }

  redo(): void {
    const to = this.#future.pop();
    if (to === undefined) return;
    this.#past.push(this.#snapshot());
    this.#group = null;
    this.#restore(to);
  }

  #snapshot(): Snapshot {
    return { doc: this.#doc, scenes: this.#scenes, activeId: this.#activeId, stored: new Map(this.#stored) };
  }

  /**
   * Called before a change lands. A continuous change soon after the last one joins its step when it
   * touches any of the same settings: an orbit that starts moving the height too, or a colour drag
   * that moves a new channel, is still one movement.
   */
  #remember(paths: readonly string[]): void {
    const now = this.#now();
    const group = this.#group;
    if (this.#continuous && group !== null && now - group.at < UNDO_GROUP_MS && paths.some((p) => group.paths.has(p))) {
      group.at = now;
      for (const p of paths) group.paths.add(p);
    } else {
      this.#past.push(this.#snapshot());
      if (this.#past.length > UNDO_DEPTH) this.#past.shift();
      // Only a continuous edit can be joined by the next one.
      this.#group = this.#continuous ? { paths: new Set(paths), at: now } : null;
    }
    this.#future = [];
  }

  #forget(): void {
    this.#past = [];
    this.#future = [];
    this.#group = null;
  }

  #restore(to: Snapshot): void {
    const slicing = this.#doc.slicing;
    this.#stored.clear();
    for (const [id, doc] of to.stored) this.#stored.set(id, doc);
    this.#scenes = to.scenes;
    this.#activeId = to.activeId;
    this.#scenesDirty = true;
    // Compared after reuse: a scene switched away and back holds an equal document under a new reference.
    const doc = reuseUnchanged(this.#doc, to.doc);
    if (doc !== this.#doc) this.#commit({ doc });
    else {
      this.#scheduleSave();
      this.#notify();
    }
    if (this.#doc.slicing !== slicing && !same(this.#doc.slicing, slicing)) this.#scheduleReslice();
  }

  /**
   * Opens a dropped .stl, .gcode or .gcode.3mf. A second call supersedes the
   * first, and a late result from the old file is dropped. A fresh part is
   * framed once and its focus point is cleared unless `keepCamera` is true
   * (or this file fulfils a pending shared link).
   */
  open(file: File, options?: { readonly keepCamera?: boolean }): Promise<void> {
    return this.#work(this.#open(file, options?.keepCamera ?? false));
  }

  async #open(file: File, keepCamera: boolean): Promise<void> {
    const job = this.#supersede();
    let source: PrintSource;
    try {
      source = await sourceOf(file);
    } catch (e) {
      if (job === this.#job) this.#fail(e);
      return;
    }
    if (job !== this.#job) return;
    if (source.kind === "stl" || source.kind === "gcode") {
      void file.arrayBuffer().then((buf) => this.#partCache.put(partCacheKey(source.fileHash), file.name, buf), () => {});
      try {
        this.#deps.storage.setItem(LAST_PART_KEY, JSON.stringify({ name: file.name, hash: source.fileHash }));
      } catch {
        // A full or blocked store only costs the offer to reopen the part next time.
      }
    }
    const preserve = keepCamera || this.#consumeSharedPart(source);
    await this.#load(job, source, preserve);
  }

  /**
   * Applies a setup decoded from a share link, restores any cached prop meshes,
   * and loads the referenced part from IndexedDB cache or `part.url` while
   * keeping the link's exact camera. When the part is not available locally,
   * the settings stay active and dropping that file later preserves the camera.
   */
  async loadShared(state: ShareState): Promise<{ readonly partStatus: "none" | "loaded" | "missing"; readonly missingName?: string; readonly error?: string }> {
    this.#pendingSharedPart = null;
    this.update((draft) => { Object.assign(draft, state.doc); });
    // Restore any cached prop STL meshes named by this shared setup.
    const propIds = [...new Set(state.doc.props.flatMap((p) => (p.shape === "mesh" && p.mesh !== null && this.propMesh(p.mesh) === null ? [p.mesh] : [])))];
    for (const id of propIds) {
      const cached = await this.#partCache.get(propCacheKey(id));
      if (cached !== null) {
        try { this.addPropMesh(cached.name, await cached.arrayBuffer()); } catch { /* ignore corrupt cache entry */ }
      }
    }
    const { part } = state;
    if (part === null) return { partStatus: "none" };
    // Already showing this exact part: keep it and the link's camera.
    if (this.#shown !== null && part.hash !== undefined && this.#shown.source.kind !== "bin"
      && this.#shown.source.fileHash.toLowerCase().startsWith(part.hash.toLowerCase())) {
      return { partStatus: "loaded" };
    }
    if (part.hash !== undefined) {
      const cached = await this.#partCache.get(partCacheKey(part.hash));
      if (cached !== null) {
        await this.open(cached, { keepCamera: true });
        return { partStatus: "loaded" };
      }
    }
    if (part.url !== undefined) {
      try {
        const res = await fetch(part.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const fallbackName = new URL(part.url).pathname.split("/").pop() || "part.stl";
        const file = new File([blob], part.name ?? fallbackName);
        await this.open(file, { keepCamera: true });
        return { partStatus: "loaded" };
      } catch (e) {
        this.#pendingSharedPart = part;
        return {
          partStatus: "missing",
          ...(part.name === undefined ? {} : { missingName: part.name }),
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }
    this.#pendingSharedPart = part;
    return { partStatus: "missing", ...(part.name === undefined ? {} : { missingName: part.name }) };
  }

  #consumeSharedPart(source: PrintSource): boolean {
    const pending = this.#pendingSharedPart;
    if (pending === null) return false;
    this.#pendingSharedPart = null;
    if (source.kind === "bin") return false;
    if (pending.hash !== undefined && source.fileHash.toLowerCase().startsWith(pending.hash.toLowerCase())) return true;
    if (pending.name !== undefined && source.file.name.toLowerCase() === pending.name.toLowerCase()) return true;
    return false;
  }

  openSample(url: string): Promise<void> {
    const job = this.#supersede();
    return this.#work(this.#load(job, { kind: "bin", url }, false));
  }

  /**
   * Freezes a scene into a photo run: the one on show, or another by id, which
   * is compiled for the photo without being shown. With more than one scene,
   * the photo's name carries the scene's name.
   */
  takePhoto(sceneId: string = this.#activeId): PhotoRun {
    if (this.#shown === null) throw new Error("Open a part before taking a photo");
    const entry = this.#entry(sceneId);
    const part = partNameOf(this.#shown.source);
    const name = this.#scenes.length > 1 ? `${part} ${entry.name}` : part;
    if (sceneId === this.#activeId) return this.#deps.takePhoto(this.#scene, name);
    // The active scene is the previous scene, so sections the two share keep their objects and Cycles can render again in its session.
    const scene = compileScene(this.#storedDoc(sceneId), this.#shown, this.#rev, this.#scene, this.#propMeshes);
    return this.#deps.takePhoto(scene, name);
  }

  // ---- scenes ------------------------------------------------------------------

  /** Adds a copy of the scene on show after it and shows the copy. Returns its id. */
  addScene(): string {
    this.#remember(["scenes"]);
    const id = `scene-${crypto.randomUUID().slice(0, 8)}`;
    const at = this.#scenes.findIndex((s) => s.id === this.#activeId) + 1;
    const scenes = [...this.#scenes];
    scenes.splice(at, 0, { id, name: freeName(this.#scenes) });
    this.#stored.set(this.#activeId, this.#doc);
    this.#setScenes(scenes, id, this.#doc);
    return id;
  }

  /** Shows another scene. Its document becomes the one every edit and the preview use. */
  switchScene(id: string): void {
    if (id === this.#activeId) return;
    this.#group = null;
    const doc = this.#storedDoc(id);
    this.#stored.delete(id);
    this.#stored.set(this.#activeId, this.#doc);
    this.#setScenes(this.#scenes, id, reuseUnchanged(this.#doc, doc));
  }

  /** Names a scene. The name is trimmed, must not be empty, and a name another scene has is refused. */
  renameScene(id: string, name: string): void {
    this.#entry(id);
    const trimmed = name.trim().slice(0, SCENE_NAME_MAX);
    if (trimmed === "") throw new DocumentError("scene.name", "a scene needs a name");
    if (this.#scenes.some((s) => s.id !== id && s.name === trimmed)) throw new DocumentError("scene.name", `another scene is called ${trimmed}`);
    if (this.#entry(id).name === trimmed) return;
    this.#remember([`rename ${id}`]);
    this.#setScenes(this.#scenes.map((s) => (s.id === id ? { id, name: trimmed } : s)), this.#activeId, this.#doc);
  }

  /** Removes a scene. Removing the one on show shows its neighbour. The last scene stays. */
  removeScene(id: string): void {
    this.#entry(id);
    if (this.#scenes.length === 1) throw new DocumentError("scene", "the last scene cannot be removed");
    this.#remember(["scenes"]);
    const at = this.#scenes.findIndex((s) => s.id === id);
    const scenes = this.#scenes.filter((s) => s.id !== id);
    if (id !== this.#activeId) {
      this.#stored.delete(id);
      this.#setScenes(scenes, this.#activeId, this.#doc);
      return;
    }
    const next = scenes[Math.min(at, scenes.length - 1)].id;
    const doc = this.#storedDoc(next);
    this.#stored.delete(next);
    this.#setScenes(scenes, next, reuseUnchanged(this.#doc, doc));
  }

  /** A copy of a scene, its entry and document, to put back after a removal. */
  sceneCopy(id: string): { readonly entry: SceneEntry; readonly doc: BoothDocument; readonly at: number } {
    return { entry: this.#entry(id), doc: id === this.#activeId ? this.#doc : this.#storedDoc(id), at: this.#scenes.findIndex((s) => s.id === id) };
  }

  /** Puts back a removed scene where it was, as an edit of its own. Shows it. Does nothing if it is still there. */
  restoreScene(copy: { readonly entry: SceneEntry; readonly doc: BoothDocument; readonly at: number }): void {
    if (this.#scenes.some((s) => s.id === copy.entry.id)) return;
    this.#remember(["scenes"]);
    const scenes = [...this.#scenes];
    scenes.splice(Math.min(copy.at, scenes.length), 0, copy.entry.name === "" || scenes.some((s) => s.name === copy.entry.name) ? { ...copy.entry, name: freeName(scenes) } : copy.entry);
    this.#stored.set(this.#activeId, this.#doc);
    this.#setScenes(scenes, copy.entry.id, reuseUnchanged(this.#doc, { ...copy.doc, slicing: this.#doc.slicing }));
  }

  #entry(id: string): SceneEntry {
    const entry = this.#scenes.find((s) => s.id === id);
    if (entry === undefined) throw new Error(`there is no scene ${id}`);
    return entry;
  }

  /** A stored scene's document with the slicing in use, since every scene shows the same part. */
  #storedDoc(id: string): BoothDocument {
    this.#entry(id);
    const stored = this.#stored.get(id) ?? this.#doc;
    return stored.slicing === this.#doc.slicing ? stored : freezeDeep({ ...stored, slicing: this.#doc.slicing });
  }

  #setScenes(scenes: readonly SceneEntry[], activeId: string, doc: BoothDocument): void {
    this.#scenes = scenes === this.#scenes ? scenes : Object.freeze(scenes);
    this.#activeId = activeId;
    this.#scenesDirty = true;
    if (doc !== this.#doc) {
      this.#commit({ doc });
      return;
    }
    this.#scheduleSave();
    this.#notify();
  }

  /**
   * Reads an STL (millimetres) into a mesh a prop can show and returns its id.
   * It changes nothing on its own: a prop names the id in one booth.update
   * (edits.addProp). Meshes last for the session, as the part does. The id is
   * a hash of the file, so a saved setup that names one shows its prop again
   * once the same file is imported again.
   */
  addPropMesh(name: string, stl: ArrayBuffer): string {
    const id = `mesh-${fnv1a(new Uint8Array(stl))}`;
    void this.#partCache.put(propCacheKey(id), name, stl);
    if (this.#propMeshes.has(id)) return id;
    this.#propMeshes.set(id, { ...stlPropGeometry(triangleSoup(stl)), name });
    // Props the document already names (a saved setup) come back now, with no document change to trigger it.
    if (this.#doc.props.some((p) => p.mesh === id)) {
      this.#scene = compileScene(this.#doc, this.#shown, this.#rev + 1, this.#scene, this.#propMeshes);
      this.#rev += 1;
      this.#notify();
    }
    return id;
  }

  /** An imported prop mesh: its file name and size, or null when it was not imported this session. */
  propMesh(id: string): { readonly name: string; readonly bounds: PropGeometry["bounds"] } | null {
    const mesh = this.#propMeshes.get(id);
    return mesh === undefined ? null : { name: mesh.name, bounds: mesh.bounds };
  }

  exportJson(): string {
    return JSON.stringify(this.#doc, null, 2);
  }

  /** Validates at the boundary, then replaces the document as one update. */
  importJson(json: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new DocumentError("document", "not valid JSON");
    }
    const imported = parseDocument(parsed);
    this.update((draft) => { Object.assign(draft, imported); });
  }

  /** Writes a pending save now. The page calls it when it is hidden, tests call it instead of waiting. */
  flush(): void {
    if (this.#cancelSave === null) return;
    this.#cancelSave();
    this.#cancelSave = null;
    this.#write();
  }

  /** Saves, stops the timers, drops anything in flight and releases the pipeline. */
  dispose(): void {
    this.flush();
    this.#cancelPendingReslice();
    this.#job += 1;
    this.#listeners.clear();
    this.#deps.print.dispose();
  }

  // ---- document ----------------------------------------------------------------

  /** Runs the mutator on a copy and returns the validated result, the current document itself when nothing changed. */
  #revise(mutate: (draft: BoothDocument) => void): BoothDocument {
    const draft = structuredClone(this.#doc);
    mutate(draft);
    return reuseUnchanged(this.#doc, parseDocument(draft));
  }

  /** The one place state changes: scene first, so a throwing compile leaves everything as it was. */
  #commit(next: { doc?: BoothDocument; print?: PrintState; shown?: LoadedPrint | null }): void {
    const doc = next.doc ?? this.#doc;
    const print = next.print ?? this.#print;
    const shown = next.shown === undefined ? this.#shown : next.shown;
    const sceneChanged = doc !== this.#doc || shown !== this.#shown;
    if (!sceneChanged && print === this.#print) return;

    if (sceneChanged) {
      this.#scene = compileScene(doc, shown, this.#rev + 1, this.#scene, this.#propMeshes);
      this.#rev += 1;
    }
    const docChanged = doc !== this.#doc;
    this.#doc = doc;
    this.#print = print;
    this.#shown = shown;
    if (docChanged) this.#scheduleSave();
    this.#notify();
  }

  #notify(): void {
    for (const fn of [...this.#listeners]) {
      try {
        fn();
      } catch (e) {
        // One bad subscriber must not starve the others or fail the edit that already landed.
        queueMicrotask(() => { throw e; });
      }
    }
  }

  // ---- print -------------------------------------------------------------------

  /** Counts print work while it runs, so whenIdle knows when none is left. */
  async #work(job: Promise<void>): Promise<void> {
    this.#working += 1;
    try {
      await job;
    } finally {
      this.#working -= 1;
      for (const check of [...this.#idleWaiters]) check();
    }
  }

  /** Starts a new job number, so everything still in flight from before is stale. */
  #supersede(): number {
    this.#cancelPendingReslice();
    return ++this.#job;
  }

  async #load(job: number, source: PrintSource, keepCamera: boolean): Promise<void> {
    const settings = this.#doc.slicing;
    this.#stl = null;
    this.#commit({ print: { status: "loading", stage: "reading", source } });
    let loaded: LoadedPrint;
    try {
      loaded = await this.#deps.print.open(source, settings, (stage) => this.#stage(job, stage, source));
    } catch (e) {
      if (job === this.#job) this.#fail(e);
      return;
    }
    if (job !== this.#job) return;
    try {
      // The part and its framing land in one commit, so no subscriber sees the new part through the old camera.
      // Shared links preserve the exact camera stored in the URL instead of re-framing.
      const doc = keepCamera
        ? this.#doc
        : this.#revise((draft) => {
          Object.assign(draft.camera, framePart(loaded.mesh, draft.camera, draft.output.aspect));
          draft.camera.focusPartPoint = null;
        });
      // Every scene shows this part, so every scene is framed on it, each keeping its own angle and lens.
      if (!keepCamera) {
        for (const [id, stored] of this.#stored) {
          const framed = structuredClone(stored);
          Object.assign(framed.camera, framePart(loaded.mesh, framed.camera, framed.output.aspect));
          framed.camera.focusPartPoint = null;
          this.#stored.set(id, freezeDeep(framed));
        }
        if (this.#stored.size > 0) {
          this.#scenesDirty = true;
          this.#scheduleSave();
        }
      }
      this.#stl = source.kind === "stl" ? source : null;
      if (!keepCamera) this.#forget();
      this.#commit({ doc, shown: loaded, print: { status: "ready", loaded } });
    } catch (e) {
      this.#fail(e);
      return;
    }
    if (source.kind === "stl") this.#resliceIfStale(settings);
  }

  #stage(job: number, stage: string, source: PrintSource): void {
    if (job !== this.#job) return;
    const now = this.#print;
    if (now.status === "loading" && now.stage === stage) return;
    this.#commit({ print: { status: "loading", stage, source } });
  }

  #fail(e: unknown): void {
    const message = e instanceof Error ? e.message : String(e);
    this.#commit({ print: { status: "error", message, loaded: this.#shown } });
  }

  #scheduleReslice(): void {
    this.#cancelPendingReslice();
    this.#cancelReslice = this.#schedule(() => {
      this.#cancelReslice = null;
      void this.#work(this.#reslice());
    }, RESLICE_QUIET_MS);
  }

  #cancelPendingReslice(): void {
    this.#cancelReslice?.();
    this.#cancelReslice = null;
  }

  /** The old mesh stays in the scene while this runs. A re-slice keeps the camera: only an open frames. */
  async #reslice(): Promise<void> {
    const stl = this.#stl;
    if (stl === null) return;
    const job = ++this.#job;
    const settings = this.#doc.slicing;
    this.#commit({ print: { status: "loading", stage: "slicing", source: stl } });
    try {
      const loaded = await this.#deps.print.reslice(settings, (stage) => this.#stage(job, stage, stl));
      if (job !== this.#job) return;
      this.#commit({ shown: loaded, print: { status: "ready", loaded } });
    } catch (e) {
      if (job === this.#job) this.#fail(e);
      return;
    }
    this.#resliceIfStale(settings);
  }

  /** Slicing was edited while a job ran with the older values: run again with the current ones. */
  #resliceIfStale(usedByJob: SliceSettings): void {
    if (!same(usedByJob, this.#doc.slicing)) void this.#work(this.#reslice());
  }

  // ---- persistence -------------------------------------------------------------

  #scheduleSave(): void {
    if (this.#cancelSave !== null) return;
    this.#cancelSave = this.#schedule(() => {
      this.#cancelSave = null;
      this.#write();
    }, SAVE_QUIET_MS);
  }

  #write(): void {
    try {
      this.#deps.storage.setItem(STORAGE_KEY, JSON.stringify(this.#doc));
      if (!this.#scenesDirty) return;
      const saved: SavedScenes = {
        active: this.#activeId,
        scenes: this.#scenes.map(({ id, name }) => ({ id, name, doc: id === this.#activeId ? null : (this.#stored.get(id) ?? null) })),
      };
      this.#deps.storage.setItem(SCENES_KEY, JSON.stringify(saved));
      this.#scenesDirty = false;
    } catch {
      // Quota or a blocked store. The session carries on and the next change tries again.
    }
  }
}

// ---- helpers -----------------------------------------------------------------

/** Missing, unreadable or invalid storage all mean a fresh document: a stale save must never keep the app from opening. */
function restore(storage: BoothDeps["storage"]): BoothDocument {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    return raw === null ? defaultDocument() : parseDocument(JSON.parse(raw));
  } catch {
    return defaultDocument();
  }
}

const FIRST_SCENE_ID = "scene-1";

/**
 * The saved scene list, or null for one scene. A stored document that no
 * longer parses drops that scene; a list whose active scene is missing is
 * not used at all, since the document under STORAGE_KEY belongs to it.
 */
function restoreScenes(storage: BoothDeps["storage"]): SavedScenes | null {
  try {
    const raw = storage.getItem(SCENES_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("active" in parsed) || !("scenes" in parsed)) return null;
    const { active, scenes } = parsed;
    if (typeof active !== "string" || !Array.isArray(scenes)) return null;
    const kept: { id: string; name: string; doc: BoothDocument | null }[] = [];
    for (const s of scenes as unknown[]) {
      if (typeof s !== "object" || s === null) continue;
      const { id, name, doc } = s as Record<string, unknown>;
      if (typeof id !== "string" || typeof name !== "string" || kept.some((k) => k.id === id || k.name === name)) continue;
      if (id === active) { kept.push({ id, name, doc: null }); continue; }
      try {
        kept.push({ id, name, doc: parseDocument(doc) });
      } catch {
        // A scene saved by an older booth that no longer parses is dropped, never the whole list.
      }
    }
    return kept.some((k) => k.id === active) ? { active, scenes: kept } : null;
  } catch {
    return null;
  }
}

/** "Scene 2", "Scene 3": the first number no scene is named with. */
function freeName(scenes: readonly SceneEntry[]): string {
  for (let n = scenes.length + 1; ; n += 1) {
    const name = `Scene ${n}`;
    if (!scenes.some((s) => s.name === name)) return name;
  }
}

/** FNV-1a, 32 bits, as eight hex digits. */
function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * The settings that differ between two documents, as dotted paths at most
 * four deep ("studio.lights.0.powerW"). Two edits with the same paths are
 * edits to the same settings.
 */
function changedPaths(a: unknown, b: unknown, path = "", depth = 4): string[] {
  if (same(a, b)) return [];
  if (depth === 0 || typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return [path];
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return [path];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].sort().flatMap((k) => changedPaths(Reflect.get(a, k), Reflect.get(b, k), path === "" ? k : `${path}.${k}`, depth - 1));
}

/** Deep equality for plain JSON data. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)));
}

function freezeDeep<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeDeep(child);
  return value;
}

/**
 * Each section of `next` is replaced by the one in `prev` when they are equal,
 * so a panel that watches `doc.camera` re-renders only when the camera changed.
 * Returns `prev` itself when nothing changed.
 */
function reuseUnchanged(prev: BoothDocument, next: BoothDocument): BoothDocument {
  const keep = <T>(old: T, fresh: T): T => (same(old, fresh) ? old : fresh);
  const merged: BoothDocument = {
    version: prev.version,
    slicing: keep(prev.slicing, next.slicing),
    filament: keep(prev.filament, next.filament),
    studio: keep(prev.studio, next.studio),
    lookBase: next.lookBase,
    camera: keep(prev.camera, next.camera),
    pose: keep(prev.pose, next.pose),
    output: keep(prev.output, next.output),
    props: keep(prev.props, next.props),
  };
  const unchanged = merged.slicing === prev.slicing && merged.filament === prev.filament && merged.studio === prev.studio
    && merged.lookBase === prev.lookBase && merged.camera === prev.camera && merged.pose === prev.pose && merged.output === prev.output
    && merged.props === prev.props;
  return unchanged ? prev : freezeDeep(merged);
}

// ---- files -------------------------------------------------------------------

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const HEAD_BYTES = 512;
const BINARY_STL_HEADER = 84;
const BINARY_STL_TRIANGLE = 50;

/**
 * Names the file's kind from its extension, then checks the bytes agree. A 3MF
 * holding no sliced plate and an OBJ become STL, which the booth slices; the
 * hash stays the dropped file's. Throws a message fit to show the user.
 */
async function sourceOf(file: File): Promise<PrintSource> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  const name = file.name.toLowerCase();
  const zip = ZIP_MAGIC.every((byte, i) => head[i] === byte);
  const fileHash = await sha256Hex(file);
  const asStl = (stl: ArrayBuffer): PrintSource => ({ kind: "stl", file: new File([stl], file.name, { type: "model/stl" }), fileHash });
  if (name.endsWith(".3mf")) {
    if (!zip) throw new Error(`${file.name} is not a 3MF file (it is not a zip archive)`);
    if (name.endsWith(".gcode.3mf")) return { kind: "gcode", file, fileHash };
    const buf = await file.arrayBuffer();
    return hasGcode(buf) ? { kind: "gcode", file, fileHash } : asStl(await stlFrom3mf(buf));
  }
  if (name.endsWith(".bgcode")) {
    if (!isBgcode(head.buffer)) throw new Error(`${file.name} is not binary G-code`);
    return { kind: "gcode", file, fileHash };
  }
  if (/\.(gcode|gco|g)$/.test(name)) {
    if (!zip && head.includes(0) && !isBgcode(head.buffer)) throw new Error(`${file.name} is not G-code (it holds binary data)`);
    return { kind: "gcode", file, fileHash };
  }
  if (name.endsWith(".stl")) {
    if (zip || !looksLikeStl(head, file.size)) throw new Error(`${file.name} is not an STL file`);
    return { kind: "stl", file, fileHash };
  }
  if (name.endsWith(".obj")) {
    if (zip || head.includes(0)) throw new Error(`${file.name} is not an OBJ file`);
    return asStl(stlFromObj(await file.text()));
  }
  throw new Error(`${file.name}: drop an .stl, .3mf or .obj model, or .gcode, .bgcode or .gcode.3mf from a slicer`);
}

/** ASCII STL starts with "solid". Binary STL is an 84 byte header and 50 bytes a triangle, and a header may start with "solid" too, so the size is the check. */
function looksLikeStl(head: Uint8Array, size: number): boolean {
  const text = new TextDecoder().decode(head.subarray(0, 64)).replace(/^﻿/, "").trimStart();
  if (text.startsWith("solid")) return true;
  if (head.length < BINARY_STL_HEADER) return false;
  const triangles = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(80, true);
  return size === BINARY_STL_HEADER + BINARY_STL_TRIANGLE * triangles;
}

async function sha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The photo's file name stem: the file or sample name without its print extension. */
function partNameOf(source: PrintSource): string {
  const raw = source.kind === "bin" ? (source.url.split(/[?#]/)[0].split("/").pop() ?? "") : source.file.name;
  return raw.replace(/\.(gcode\.3mf|3mf|bgcode|gcode|gco|g|stl|obj|bin)$/i, "") || "part";
}
