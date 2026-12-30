/**
 * webgpu-scene-cache.ts: the WebGPU engine's scene resources (part BVH, part shading vertices,
 * studio, world) and the work that builds them ahead of a photo.
 *
 * Three things happen here, one at a time where they touch the cache:
 * - ensure: makes the cache match a scene, building only what changed. Jobs run in a queue, so a
 *   render that arrives during a head start waits for it and reuses what it built.
 * - the early BVH: the part's BVH needs only the CPU and the hidden faces, so it starts as soon
 *   as those are in (from the engine's fits at a press, or from a head start), while the device
 *   and pipelines come up. ensure takes it over.
 * - prepare (the head start) and eviction: what no photo uses is let go IDLE_MS after the last
 *   job, or when the tab is hidden; an engine hook drops a device no photo used.
 *
 * Everything that costs (the BVH, packing, uploads, timers, the page's turns) comes in through
 * CacheDeps, so tests/webgpu-scene-cache.test.ts drives the races with fakes.
 */
import type { BeadMaterial, BackdropSection, PartSection, PropItem, Scene } from "../scene";
import type { BvhData } from "./webgpu-bvh";

type Mesh = PartSection["mesh"];

export interface PartBlasGpu {
  readonly device: GPUDevice;
  readonly mesh: Mesh;
  readonly hidden: Uint8Array | undefined;
  readonly triCount: number;
  readonly nodeCount: number;
  readonly triOrder: Uint32Array;
  readonly posBuf: GPUBuffer;
  readonly trisBuf: GPUBuffer;
  readonly nodesBuf: GPUBuffer;
  readonly posBytes: number;
  readonly trisBytes: number;
  readonly nodesBytes: number;
}

export interface PartShadingGpu {
  readonly device: GPUDevice;
  readonly mesh: Mesh;
  readonly hidden: Uint8Array | undefined;
  readonly layers: BeadMaterial["layers"];
  readonly speedGain: number;
  readonly paletteShading: BeadMaterial["palette"];
  readonly vertsBuf: GPUBuffer;
  readonly bytes: number;
}

export interface StudioGpu {
  readonly device: GPUDevice;
  readonly backdrop: BackdropSection;
  readonly props: readonly PropItem[];
  readonly buf: GPUBuffer;
  readonly trisOff: number;
  readonly posOff: number;
  readonly normOff: number;
  readonly matsOff: number;
  readonly bytes: number;
}

export interface HdrGpu {
  readonly device: GPUDevice;
  readonly hdrId: string;
  readonly width: number;
  readonly height: number;
  readonly envPower: number;
  readonly buf: GPUBuffer;
  readonly bytes: number;
}

/** What a device must offer the cache: a device and its storage binding limit. */
export interface CacheRuntime {
  readonly device: GPUDevice;
  readonly maxBindingBytes: number;
}

export interface StudioData {
  readonly u32: Uint32Array;
  readonly trisOff: number;
  readonly posOff: number;
  readonly normOff: number;
  readonly matsOff: number;
}

export interface WorldData {
  readonly width: number;
  readonly height: number;
  readonly envPower: number;
  readonly packed: Float32Array;
}

/** The costly steps, injected. The engine passes the real ones; tests pass fakes. */
export interface CacheDeps {
  readonly hiddenFacesSettled: (mesh: Mesh) => Promise<void>;
  readonly visibleTriangles: (mesh: Mesh) => number;
  readonly visiblePart: (mesh: Mesh) => Mesh;
  readonly visiblePartInSlices: (mesh: Mesh, pause: () => Promise<void>) => Promise<Mesh>;
  readonly buildBvh: (positions: Float32Array, indices: Uint32Array, options: { maxLeaf: number; signal: AbortSignal; pause?: () => Promise<void> }) => Promise<BvhData>;
  readonly packPartVerts: (mesh: Mesh, material: BeadMaterial, pause: (() => Promise<void>) | null) => Promise<Uint32Array>;
  readonly buildStudio: (backdrop: BackdropSection, props: readonly PropItem[]) => StudioData;
  readonly loadWorld: (hdrId: string) => Promise<WorldData>;
  /** Uploads to a new storage buffer; with `pause`, in slices with a turn for the page between them. */
  readonly upload: (device: GPUDevice, src: ArrayBufferView, pause: (() => Promise<void>) | null) => Promise<GPUBuffer>;
  /** A turn for the page. */
  readonly pause: () => Promise<void>;
  readonly maxLeafFor: (maxBindingBytes: number) => number;
  readonly measure: (stage: string, startMs: number) => void;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  /** Whether the page is hidden, and a way to hear when that changes. Absent outside a page. */
  readonly visibility?: { readonly hidden: () => boolean; readonly onChange: (fn: () => void) => () => void };
  readonly idleMs: number;
  /** True while the engine is about to use what is cached (a press between fits and the render): eviction waits. */
  readonly busy?: () => boolean;
  /** Milliseconds, for when a hidden tab let go of what a visible one would still hold. Date.now by default. */
  readonly now?: () => number;
}

/** `work`, or a rejection with the abort reason as soon as `signal` is cancelled. "finish" does not cancel. */
export function untilCancelled<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted && signal.reason !== "finish") {
    // The operation has already begun and may still reject when its buffers are destroyed.
    void work.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { if (signal.reason !== "finish") reject(signal.reason); };
    signal.addEventListener("abort", onAbort);
    work.then(resolve, reject).finally(() => { signal.removeEventListener("abort", onAbort); });
  });
}

const cancelled = (signal: AbortSignal) => signal.aborted && signal.reason !== "finish";

function sameSlotShading(
  a: BeadMaterial["palette"],
  b: BeadMaterial["palette"],
): boolean {
  if (a === b) return true;
  return !!a && !!b && a.length === b.length
    && a.every((slot, i) => slot.layers === b[i].layers && slot.speedGain === b[i].speedGain);
}

function shadingMatches(cached: PartShadingGpu | null, part: PartSection): boolean {
  const mat = part.material;
  return cached !== null && cached.mesh === part.mesh && cached.hidden === part.mesh.hidden
    && cached.layers === mat.layers && cached.speedGain === mat.speedGain
    && sameSlotShading(cached.paletteShading, mat.palette);
}

/** Whether two scenes need the same cached resources (part BVH and shading, studio, world). */
function samePreparedWork(a: Scene, b: Scene): boolean {
  const am = a.part?.material, bm = b.part?.material;
  return a.part?.mesh === b.part?.mesh
    && am?.layers === bm?.layers && am?.speedGain === bm?.speedGain
    && sameSlotShading(am?.palette, bm?.palette)
    && a.backdrop === b.backdrop && a.props === b.props && a.world.hdrId === b.world.hdrId;
}

interface EarlyBvh {
  readonly mesh: Mesh;
  readonly hidden: Uint8Array | undefined;
  readonly maxLeaf: number;
  readonly vis: Mesh;
  readonly build: Promise<BvhData>;
  readonly startedAt: number;
}

export class SceneCache {
  partBlas: PartBlasGpu | null = null;
  partShading: PartShadingGpu | null = null;
  studio: StudioGpu | null = null;
  hdr: HdrGpu | null = null;
  /** Renders running now. A head start never runs beside one. */
  rendering = 0;

  readonly #deps: CacheDeps;
  /** Called after everything was let go, so the engine can drop a device no photo used. */
  readonly #onReleased: () => void;
  #timer: unknown = null;
  /** When the running eviction clock lets go; null while no clock runs. */
  #clockEndsAt: number | null = null;
  /** Until when a visible tab would still hold what a hidden one let go of early (-Infinity: nothing). */
  #heldUntil = -Infinity;
  /** A rebuild for a tab shown again is held only until the clock it replaces would have run out; null: a full clock. */
  #clockCap: number | null = null;
  #stopWatching: (() => void) | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #preparing: { readonly scene: Scene; readonly controller: AbortController } | null = null;
  /** A part BVH begun before the device was up; kept until uploaded, so a job cut short leaves it for the next. */
  #earlyBvh: EarlyBvh | null = null;
  /** The early BVH run for one part, so the press and the head start share it; another part stops it. */
  #earlyRun: { readonly mesh: Mesh; readonly controller: AbortController; readonly done: Promise<void> } | null = null;

  constructor(deps: CacheDeps, onReleased: () => void) {
    this.#deps = deps;
    this.#onReleased = onReleased;
  }

  get preparing(): boolean {
    return this.#preparing !== null;
  }

  /** Anything on the GPU, or an early BVH (a mesh copy and a tree in memory), that eviction should let go. */
  get holdsAnything(): boolean {
    return this.partBlas !== null || this.partShading !== null || this.studio !== null || this.hdr !== null || this.#earlyBvh !== null;
  }

  /** Bytes the cached entries take on the GPU. */
  get bytes(): number {
    return (this.partBlas ? this.partBlas.posBytes + this.partBlas.trisBytes + this.partBlas.nodesBytes : 0)
      + (this.partShading?.bytes ?? 0) + (this.studio?.bytes ?? 0) + (this.hdr?.bytes ?? 0);
  }

  /** Everything `scene` needs is cached. */
  holds(scene: Scene): boolean {
    const part = scene.part;
    if (part === null) return this.studio?.backdrop === scene.backdrop && this.studio.props === scene.props && this.hdr?.hdrId === scene.world.hdrId;
    const hidden = part.mesh.hidden;
    return this.partBlas?.mesh === part.mesh && this.partBlas.hidden === hidden
      && shadingMatches(this.partShading, part)
      && this.studio?.backdrop === scene.backdrop && this.studio.props === scene.props && this.hdr?.hdrId === scene.world.hdrId;
  }

  // ---- eviction ---------------------------------------------------------------------------

  /** Lets go of every entry and of the early BVH, then tells the engine. */
  release(): void {
    this.#heldUntil = -Infinity;
    this.#clockCap = null;
    // A head start still building would only make again what was let go.
    this.#preparing?.controller.abort("released");
    this.#earlyRun?.controller.abort("released");
    this.#earlyRun = null;
    this.#earlyBvh = null;
    if (this.partBlas) { this.partBlas.posBuf.destroy(); this.partBlas.trisBuf.destroy(); this.partBlas.nodesBuf.destroy(); this.partBlas = null; }
    if (this.partShading) { this.partShading.vertsBuf.destroy(); this.partShading = null; }
    if (this.studio) { this.studio.buf.destroy(); this.studio = null; }
    if (this.hdr) { this.hdr.buf.destroy(); this.hdr = null; }
    this.cancelEviction();
    this.#onReleased();
  }

  cancelEviction(): void {
    if (this.#timer !== null) {
      this.#deps.clearTimer(this.#timer);
      this.#timer = null;
    }
    this.#clockEndsAt = null;
    this.#stopWatching?.();
    this.#stopWatching = null;
  }

  /** Lets go of everything IDLE_MS from now, or at once in a hidden tab. */
  scheduleEviction(): void {
    this.cancelEviction();
    const vis = this.#deps.visibility;
    // A hidden tab lets go at once, unless a press is about to use the cache.
    if (vis?.hidden() && !this.#deps.busy?.()) {
      this.#releaseHidden(this.#clockCap ?? this.#now() + this.#deps.idleMs);
      return;
    }
    const ms = this.#clockCap === null ? this.#deps.idleMs : Math.max(0, Math.min(this.#deps.idleMs, this.#clockCap - this.#now()));
    this.#clockEndsAt = this.#now() + ms;
    this.#timer = this.#deps.setTimer(() => {
      this.#timer = null;
      this.#clockEndsAt = null;
      // A press is about to use the cache: try again a full clock later rather than pull it from under the photo.
      if (this.#deps.busy?.()) {
        this.#clockCap = null;
        this.scheduleEviction();
      } else {
        this.release();
      }
    }, ms);
    this.#stopWatching = vis?.onChange(() => {
      if (vis.hidden() && !this.#deps.busy?.()) this.#releaseHidden(this.#clockEndsAt ?? this.#now() + this.#deps.idleMs);
    }) ?? null;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** Lets go because the tab is hidden, remembering that a visible tab would have held what there was until `until`. */
  #releaseHidden(until: number): void {
    // Only work that existed counts: a clock that ran for a device alone held nothing to build again.
    // What an earlier hidden release (or a head start the hidden tab skipped) left to rebuild still counts.
    const held = this.holdsAnything || this.#preparing !== null || this.#earlyRun !== null;
    const before = this.#heldUntil;
    this.release();
    this.#heldUntil = Math.max(held ? until : -Infinity, before);
  }

  /** The tab is hidden and nothing is about to use the cache: let go now, as the clock would. */
  #hiddenAndIdle(): boolean {
    return this.#deps.visibility?.hidden() === true && this.rendering === 0 && this.#deps.busy?.() !== true;
  }

  /** After work, when nothing runs or waits: start the eviction clock if anything is held. */
  #settleIdle(): void {
    if (this.rendering === 0 && this.#preparing === null && this.holdsAnything) this.scheduleEviction();
  }

  // ---- the queue --------------------------------------------------------------------------

  /** Runs resource work one job at a time; work a cancelled render left running still ends in eviction. */
  serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => {});
    void run.finally(() => { this.#settleIdle(); }).catch(() => {});
    return run;
  }

  // ---- the early BVH ----------------------------------------------------------------------

  /** Starts (or joins) the early BVH of `mesh`. Resolves once it has started or found nothing to do. */
  startEarly(mesh: Mesh, maxLeaf: Promise<number>): Promise<void> {
    if (this.#earlyRun?.mesh === mesh && !this.#earlyRun.controller.signal.aborted) return this.#earlyRun.done;
    this.#earlyRun?.controller.abort("another part");
    const controller = new AbortController();
    const done = this.#buildEarly(mesh, maxLeaf, controller.signal).catch(() => {});
    this.#earlyRun = { mesh, controller, done };
    return done;
  }

  /** Stops the early BVH unless it is for `unless`. */
  stopEarly(unless: Mesh | undefined): void {
    if (this.#earlyRun !== null && this.#earlyRun.mesh !== unless) {
      this.#earlyRun.controller.abort("another part");
      this.#earlyRun = null;
    }
    if (this.#earlyBvh !== null && this.#earlyBvh.mesh !== unless) this.#earlyBvh = null;
  }

  async #buildEarly(mesh: Mesh, maxLeafPromise: Promise<number>, signal: AbortSignal): Promise<void> {
    const d = this.#deps;
    const maxLeaf = await maxLeafPromise;
    await d.hiddenFacesSettled(mesh);
    if (signal.aborted) return;
    const hidden = mesh.hidden;
    if (this.partBlas?.mesh === mesh && this.partBlas.hidden === hidden) return;
    if (this.#earlyBvh?.mesh === mesh && this.#earlyBvh.hidden === hidden) return;
    const tVis = performance.now();
    const vis = await d.visiblePartInSlices(mesh, d.pause);
    d.measure("visible", tVis);
    if (signal.aborted) return;
    if (this.partBlas?.mesh === mesh && this.partBlas.hidden === hidden) return;
    const startedAt = performance.now();
    const build = d.buildBvh(vis.position, vis.index, { maxLeaf, signal, pause: d.pause });
    const mine: EarlyBvh = { mesh, hidden, maxLeaf, vis, build, startedAt };
    this.#earlyBvh = mine;
    build.catch(() => { if (this.#earlyBvh === mine) this.#earlyBvh = null; });
    // Whoever started it (a press's fits, a head start) may be gone by the time it ends, a press
    // cancelled before its render among them: once built, it goes on the clock like anything held.
    void build.then(() => { this.#settleIdle(); }, () => {});
  }

  // ---- ensure -----------------------------------------------------------------------------

  /**
   * Makes the cache match `scene` on `rt`, building and uploading only what changed. Call it
   * inside serialized(). `background` work gives the page turns between slices.
   */
  async ensure(scene: Scene, rt: CacheRuntime, signal: AbortSignal, background = false): Promise<{ bvhMs: number; bvhCached: boolean }> {
    const d = this.#deps;
    // Queued behind a prepare, a render may have been cancelled before its turn came.
    if (cancelled(signal)) throw signal.reason;
    const { device } = rt;
    const pause = background ? d.pause : null;
    // Entries from another device (one that was lost or dropped) are of no use on this one.
    if (this.partBlas && this.partBlas.device !== device) { this.partBlas.posBuf.destroy(); this.partBlas.trisBuf.destroy(); this.partBlas.nodesBuf.destroy(); this.partBlas = null; }
    if (this.partShading && this.partShading.device !== device) { this.partShading.vertsBuf.destroy(); this.partShading = null; }
    if (this.studio && this.studio.device !== device) { this.studio.buf.destroy(); this.studio = null; }
    if (this.hdr && this.hdr.device !== device) { this.hdr.buf.destroy(); this.hdr = null; }
    if (scene.part) await d.hiddenFacesSettled(scene.part.mesh);
    if (cancelled(signal)) throw signal.reason;
    const hidden = scene.part?.mesh.hidden;
    const maxLeaf = d.maxLeafFor(rt.maxBindingBytes);
    let bvhMs = 0;
    let bvhCached = false;
    // 1. Part BLAS and 2. part shading vertices. The BVH builds in workers while the page packs
    // the shading vertices, and both use one copy of the visible part.
    if (scene.part) {
      const part = scene.part;
      let vis: Mesh | null = null;
      const visible = async () => {
        if (vis === null) {
          const tVis = performance.now();
          vis = background ? await d.visiblePartInSlices(part.mesh, d.pause) : d.visiblePart(part.mesh);
          d.measure("visible", tVis);
        }
        return vis;
      };
      let pending: { readonly vis: Mesh; readonly build: Promise<BvhData>; readonly startedAt: number } | null = null;
      if (this.partBlas && this.partBlas.mesh === part.mesh && this.partBlas.hidden === hidden) {
        bvhCached = true;
      } else {
        if (this.partBlas) { this.partBlas.posBuf.destroy(); this.partBlas.trisBuf.destroy(); this.partBlas.nodesBuf.destroy(); this.partBlas = null; }
        // An early build of this part may still be cutting out its visible faces; wait for it to start rather than build twice.
        const run = this.#earlyRun;
        if (run !== null && run.mesh === part.mesh && !run.controller.signal.aborted) await untilCancelled(run.done, signal);
        const early = this.#earlyBvh !== null && this.#earlyBvh.mesh === part.mesh && this.#earlyBvh.hidden === hidden && this.#earlyBvh.maxLeaf === maxLeaf ? this.#earlyBvh : null;
        if (early !== null) {
          // Begun before the device was up. Should it fail, build again here.
          vis = early.vis;
          const own = () => d.buildBvh(early.vis.position, early.vis.index, { maxLeaf, signal, ...(pause ? { pause } : {}) });
          // Not when this job was cancelled (or the cache let go of it): nobody would use the tree.
          const build = early.build.catch(() => (cancelled(signal) ? Promise.reject(signal.reason as unknown) : own()));
          build.catch(() => {});
          pending = { vis: early.vis, build, startedAt: early.startedAt };
        } else {
          const v = await visible();
          if (cancelled(signal)) throw signal.reason;
          const startedAt = performance.now();
          const build = d.buildBvh(v.position, v.index, { maxLeaf, signal, ...(pause ? { pause } : {}) });
          // Awaited below; if packing throws first, the build's own failure is not the one to report.
          build.catch(() => {});
          pending = { vis: v, build, startedAt };
        }
      }

      const mat = part.material;
      if (!shadingMatches(this.partShading, part)) {
        if (this.partShading) { this.partShading.vertsBuf.destroy(); this.partShading = null; }
        const tPack = performance.now();
        const packed = await d.packPartVerts(await visible(), mat, pause);
        if (cancelled(signal)) throw signal.reason;
        d.measure("pack-verts", tPack);
        this.partShading = {
          device, mesh: part.mesh, hidden, layers: mat.layers, speedGain: mat.speedGain, paletteShading: mat.palette,
          vertsBuf: await d.upload(device, packed, pause), bytes: packed.byteLength,
        };
      }

      if (pending !== null) {
        const bvh = await pending.build;
        if (cancelled(signal)) throw signal.reason;
        bvhMs = performance.now() - pending.startedAt;
        d.measure("bvh", pending.startedAt);
        if (bvh.nodes.byteLength > rt.maxBindingBytes) {
          if (this.#earlyBvh?.mesh === part.mesh) this.#earlyBvh = null;
          throw new Error(`part BVH (${(bvh.nodes.byteLength / 1048576).toFixed(0)} MiB) exceeds GPU storage binding limit`);
        }
        const made: GPUBuffer[] = [];
        try {
          for (const data of [pending.vis.position, bvh.reorderedIndices, bvh.nodes]) made.push(await d.upload(device, data, pause));
        } catch (error) {
          for (const b of made) b.destroy();
          if (!cancelled(signal) && this.#earlyBvh?.mesh === part.mesh) this.#earlyBvh = null;
          throw error;
        }
        const [posBuf, trisBuf, nodesBuf] = made;
        this.partBlas = {
          device, mesh: part.mesh, hidden, triCount: d.visibleTriangles(part.mesh), nodeCount: bvh.nodeCount, triOrder: bvh.triOrder,
          posBuf, trisBuf, nodesBuf,
          posBytes: pending.vis.position.byteLength, trisBytes: bvh.reorderedIndices.byteLength, nodesBytes: bvh.nodes.byteLength,
        };
        if (this.#earlyBvh?.mesh === part.mesh) this.#earlyBvh = null;
      }
    } else {
      bvhCached = true;
    }
    if (cancelled(signal)) throw signal.reason;

    // 3. Studio BLAS
    if (!(this.studio && this.studio.backdrop === scene.backdrop && this.studio.props === scene.props)) {
      if (this.studio) { this.studio.buf.destroy(); this.studio = null; }
      const tStudio = performance.now();
      const st = d.buildStudio(scene.backdrop, scene.props);
      d.measure("studio", tStudio);
      this.studio = {
        device, backdrop: scene.backdrop, props: scene.props,
        buf: await d.upload(device, st.u32, null),
        trisOff: st.trisOff, posOff: st.posOff, normOff: st.normOff, matsOff: st.matsOff,
        bytes: st.u32.byteLength,
      };
    }

    // 4. HDR world and its importance tables
    if (!(this.hdr && this.hdr.hdrId === scene.world.hdrId)) {
      if (this.hdr) { this.hdr.buf.destroy(); this.hdr = null; }
      const tHdr = performance.now();
      const world = await d.loadWorld(scene.world.hdrId);
      this.hdr = {
        device, hdrId: scene.world.hdrId, width: world.width, height: world.height,
        envPower: world.envPower, buf: await d.upload(device, world.packed, null), bytes: world.packed.byteLength,
      };
      d.measure("hdr", tHdr);
    }

    return { bvhMs, bvhCached };
  }

  // ---- renders and head starts --------------------------------------------------------------

  /** A render of `scene` begins: another part's head start and early BVH stop, and nothing is evicted under it. */
  beginRender(scene: Scene): void {
    if (this.#preparing !== null && this.#preparing.scene.part?.mesh !== scene.part?.mesh) this.#preparing.controller.abort("superseded");
    this.stopEarly(scene.part?.mesh);
    this.rendering++;
    this.cancelEviction();
    // A photo restarts the full clock.
    this.#clockCap = null;
  }

  endRender(): void {
    this.rendering--;
    this.#settleIdle();
  }

  /**
   * The head start: the early BVH, then ensure in the background. `runtime` gives the device.
   * With `returning` (a tab shown again), only rebuilds what the hidden tab let go of before a
   * visible one's clock would have. Does nothing while a render runs, or when everything is built (which leaves the eviction
   * clock alone, so edits do not hold the buffers). Never rejects.
   */
  async prepare(scene: Scene, signal: AbortSignal, runtime: () => Promise<CacheRuntime>, maxLeaf: Promise<number>, returning = false): Promise<void> {
    const part = scene.part;
    if (this.rendering > 0 || part === null || signal.aborted || this.holds(scene)) return;
    // A tab coming back builds again only what a visible tab would still hold: what it let go of early, before its clock ran out.
    // That rebuild is held only until then, so switching tabs often does not keep it, and rebuild it, for ever.
    if (returning && !(this.#now() < this.#heldUntil)) return;
    // A hidden tab builds nothing it would let go of at once; coming back builds it, as it would what it let go of.
    if (this.#hiddenAndIdle()) {
      if (!returning) this.#heldUntil = Math.max(this.#heldUntil, this.#now() + this.#deps.idleMs);
      return;
    }
    if (this.#preparing !== null) {
      if (samePreparedWork(this.#preparing.scene, scene)) return;
      this.#preparing.controller.abort("superseded");
    }
    this.#clockCap = returning ? this.#heldUntil : null;
    const controller = new AbortController();
    const stop = () => { controller.abort(signal.reason); };
    signal.addEventListener("abort", stop);
    // Only the part changing (the caller's signal) ends the early BVH; a newer head start for this part reuses it.
    const stopEarly = () => { if (this.#earlyRun?.mesh === part.mesh && this.rendering === 0) this.stopEarly(undefined); };
    signal.addEventListener("abort", stopEarly, { once: true });
    const mine = { scene, controller };
    this.#preparing = mine;
    // Hidden while it builds: let go at once (which stops it), as a hidden tab does what is built.
    const vis = this.#deps.visibility;
    const unwatch = vis?.onChange(() => {
      if (this.#preparing === mine && this.#hiddenAndIdle()) this.#releaseHidden(this.#clockCap ?? this.#now() + this.#deps.idleMs);
    }) ?? null;
    try {
      const early = this.startEarly(part.mesh, maxLeaf);
      let rt: CacheRuntime;
      try {
        rt = await runtime();
      } catch (error) {
        // No device: the BVH begun for it would only take the CPU and hold memory, unless a press is about to use it.
        if (this.rendering === 0 && !this.#deps.busy?.()) this.stopEarly(undefined);
        throw error;
      }
      await early;
      await this.serialized(async () => {
        // A render that started since owns the cache; it builds what it needs itself.
        if (this.rendering > 0 || controller.signal.aborted) return;
        this.cancelEviction();
        const t0 = performance.now();
        await this.ensure(scene, rt, controller.signal, true);
        this.#deps.measure("prepare", t0);
      });
    } catch {
      // Preparing is only ever a head start. The photo builds whatever is missing.
    } finally {
      unwatch?.();
      signal.removeEventListener("abort", stop);
      // The early BVH has been taken over or stopped by now; the caller's signal outlives many head starts.
      signal.removeEventListener("abort", stopEarly);
      if (this.#preparing === mine) this.#preparing = null;
      this.#settleIdle();
    }
  }
}
