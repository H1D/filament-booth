import { describe, expect, test, vi } from "vitest";
import { defaultDocument } from "../src/document";
import { compileScene, type PartSection, type Scene } from "../src/scene";
import type { BvhData } from "../src/photo/webgpu-bvh";
import { SceneCache, untilCancelled, type CacheDeps, type CacheRuntime } from "../src/photo/webgpu-scene-cache";

type Mesh = PartSection["mesh"];

interface FakeBuffer { readonly device: string; destroyed: boolean; destroy(): void }

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0)); };

const base = compileScene(defaultDocument(), null, 1);

function mesh(): Mesh {
  return { position: new Float32Array(9), index: Uint32Array.of(0, 1, 2), normal: new Int16Array(9), tangent: new Int16Array(9), word: new Float32Array(3), tris: 1 } as unknown as Mesh;
}

/** A scene with a part on `m`; `variant` changes the backdrop so the scene differs but the part does not. */
function sceneOf(m: Mesh, variant = 0): Scene {
  const part = { mesh: m, material: { layers: {}, speedGain: 0 } } as unknown as PartSection;
  return { ...base, part, backdrop: variant === 0 ? base.backdrop : { ...base.backdrop } };
}

const bvhData = (): BvhData => ({ nodes: new Uint32Array(16), reorderedIndices: Uint32Array.of(0, 1, 2), triOrder: Uint32Array.of(0), nodeCount: 1, rootMin: [0, 0, 0], rootMax: [1, 1, 1] });

/** The cache over fakes: BVH builds wait for the test, timers are recorded, uploads make fake buffers. */
function setup(options: { busy?: () => boolean; now?: () => number } = {}) {
  const builds: { signal: AbortSignal; done: ReturnType<typeof deferred<BvhData>> }[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const buffers: FakeBuffer[] = [];
  let packs = 0;
  let hidden = false;
  const visibilityListeners = new Set<() => void>();
  const deps: CacheDeps = {
    hiddenFacesSettled: async () => {},
    visibleTriangles: () => 1,
    visiblePart: (m) => m,
    visiblePartInSlices: async (m) => m,
    buildBvh: (_p, _i, { signal }) => {
      const done = deferred<BvhData>();
      // As buildBvhParallel: an aborted signal fails the build, at once if it already was.
      if (signal.aborted) done.reject(signal.reason);
      signal.addEventListener("abort", () => { done.reject(signal.reason); });
      builds.push({ signal, done });
      return done.promise;
    },
    packPartVerts: async () => { packs++; return new Uint32Array(4); },
    buildStudio: () => ({ u32: new Uint32Array(4), trisOff: 0, posOff: 0, normOff: 0, matsOff: 0 }),
    loadWorld: async () => ({ width: 1, height: 1, envPower: 1, packed: new Float32Array(4) }),
    upload: async (device) => {
      const b: FakeBuffer = { device: (device as unknown as { name: string }).name, destroyed: false, destroy() { this.destroyed = true; } };
      buffers.push(b);
      return b as unknown as GPUBuffer;
    },
    pause: async () => {},
    maxLeafFor: () => 4,
    measure: () => {},
    setTimer: (fn, ms) => { const t = { fn: () => { t.live = false; fn(); }, ms, live: true }; timers.push(t); return t; },
    clearTimer: (h) => { (h as { live: boolean }).live = false; },
    visibility: { hidden: () => hidden, onChange: (fn) => { visibilityListeners.add(fn); return () => { visibilityListeners.delete(fn); }; } },
    idleMs: 120_000,
    ...(options.busy ? { busy: options.busy } : {}),
    ...(options.now ? { now: options.now } : {}),
  };
  const released: { preparing: boolean }[] = [];
  const cache = new SceneCache(deps, () => { released.push({ preparing: cache.preparing }); });
  const rt = (name: string): CacheRuntime => ({ device: { name } as unknown as GPUDevice, maxBindingBytes: 1 << 30 });
  const liveTimers = () => timers.filter((t) => t.live);
  const hide = () => { hidden = true; for (const fn of visibilityListeners) fn(); };
  const show = () => { hidden = false; for (const fn of visibilityListeners) fn(); };
  return { cache, builds, timers, liveTimers, buffers, released, rt, hide, show, packCount: () => packs };
}

/** A render's resource step, as the engine runs it. */
async function render(cache: SceneCache, scene: Scene, rt: CacheRuntime, signal = new AbortController().signal) {
  cache.beginRender(scene);
  try {
    return await untilCancelled(cache.serialized(() => cache.ensure(scene, rt, signal)), signal);
  } finally {
    cache.endRender();
  }
}

describe("SceneCache", () => {
  test("a render that comes during a head start waits for it and reuses its BVH", async () => {
    const { cache, builds, rt } = setup();
    const scene = sceneOf(mesh());
    const device = rt("a");
    const prep = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(1);
    const rendered = render(cache, scene, device);
    await tick();
    builds[0].done.resolve(bvhData());
    await prep;
    const r = await rendered;
    expect(builds.length).toBe(1);
    expect(r.bvhCached).toBe(true);
    expect(cache.partBlas?.mesh).toBe(scene.part?.mesh);
  });

  test("a press after the head start built everything builds nothing", async () => {
    const { cache, builds, rt } = setup();
    const scene = sceneOf(mesh());
    const device = rt("a");
    const prep = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    builds[0].done.resolve(bvhData());
    await prep;
    const r = await render(cache, scene, device);
    expect(r.bvhCached).toBe(true);
    expect(builds.length).toBe(1);
  });

  test("an edit that does not touch the part keeps the BVH the head start began", async () => {
    const { cache, builds, rt } = setup();
    const m = mesh();
    const device = rt("a");
    const signal = new AbortController().signal;
    const first = cache.prepare(sceneOf(m), signal, async () => device, Promise.resolve(4));
    await tick();
    const edited = sceneOf(m, 1);
    const second = cache.prepare(edited, signal, async () => device, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(1);
    expect(builds[0].signal.aborted).toBe(false);
    builds[0].done.resolve(bvhData());
    await Promise.all([first, second]);
    expect(builds.length).toBe(1);
    // The edit's own backdrop is built, on the BVH the first head start began.
    expect(cache.holds(edited)).toBe(true);
  });

  test("a render of another part stops the head start's BVH", async () => {
    const { cache, builds, rt } = setup();
    const device = rt("a");
    void cache.prepare(sceneOf(mesh()), new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    const other = render(cache, sceneOf(mesh()), device);
    await tick();
    expect(builds[0].signal.aborted).toBe(true);
    // Only the render's own build is still live.
    const live = builds.filter((b) => !b.signal.aborted);
    expect(live.length).toBe(1);
    live[0].done.resolve(bvhData());
    await other;
  });

  test("the caller's signal (the part changed) stops the early BVH", async () => {
    const { cache, builds, rt } = setup();
    const controller = new AbortController();
    void cache.prepare(sceneOf(mesh()), controller.signal, async () => rt("a"), Promise.resolve(4));
    await tick();
    controller.abort("the part changed");
    expect(builds[0].signal.aborted).toBe(true);
  });

  test("a render cancelled while it waits behind a head start rejects at once; the head start's work still ends in the eviction clock", async () => {
    const { cache, builds, liveTimers, rt } = setup();
    const scene = sceneOf(mesh());
    const device = rt("a");
    const prep = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    const controller = new AbortController();
    const rendered = render(cache, scene, device, controller.signal);
    await tick();
    controller.abort("cancel");
    await expect(rendered).rejects.toBe("cancel");
    builds[0].done.resolve(bvhData());
    await prep;
    await tick();
    expect(cache.partBlas).not.toBeNull();
    expect(liveTimers().map((t) => t.ms)).toEqual([120_000]);
  });

  test("entries made on another device are let go and made again", async () => {
    const { cache, builds, buffers, rt } = setup();
    const scene = sceneOf(mesh());
    const first = render(cache, scene, rt("a"));
    await tick();
    builds[0].done.resolve(bvhData());
    await first;
    const old = buffers.filter((b) => b.device === "a");
    const second = render(cache, scene, rt("b"));
    await tick();
    builds[1].done.resolve(bvhData());
    await second;
    expect(old.every((b) => b.destroyed)).toBe(true);
    expect(cache.partBlas?.device).toEqual(rt("b").device);
  });

  test("the clock lets everything go; a hidden tab does at once; the hook sees whether a head start runs", async () => {
    const { cache, builds, liveTimers, buffers, released, rt, hide } = setup();
    const scene = sceneOf(mesh());
    const r = render(cache, scene, rt("a"));
    await tick();
    builds[0].done.resolve(bvhData());
    await r;
    await tick();
    expect(liveTimers().length).toBe(1);
    liveTimers()[0].fn();
    expect(buffers.every((b) => b.destroyed)).toBe(true);
    expect(cache.holdsAnything).toBe(false);
    expect(released).toEqual([{ preparing: false }]);
    // A head start in a tab that is then hidden: released at once, with the hook told a head start runs.
    const builtBefore = builds.length;
    const prep = cache.prepare(scene, new AbortController().signal, async () => rt("a"), Promise.resolve(4));
    await tick();
    hide();
    expect(released.at(-1)).toEqual({ preparing: true });
    expect(builds.at(-1)?.signal.aborted).toBe(true);
    await prep;
    await tick();
    // Nothing was built again behind the release.
    expect(builds.length).toBe(builtBefore + 1);
    expect(cache.holdsAnything).toBe(false);
  });

  test("a head start does nothing while a render runs, or when everything is built", async () => {
    const { cache, builds, rt } = setup();
    const scene = sceneOf(mesh());
    cache.beginRender(scene);
    await cache.prepare(scene, new AbortController().signal, async () => rt("a"), Promise.resolve(4));
    expect(builds.length).toBe(0);
    cache.endRender();
    const spy = vi.fn(async () => rt("a"));
    const r = render(cache, scene, rt("a"));
    await tick();
    builds[0].done.resolve(bvhData());
    await r;
    await cache.prepare(scene, new AbortController().signal, spy, Promise.resolve(4));
    expect(spy).not.toHaveBeenCalled();
  });

  test("a head start whose device fails stops its early BVH", async () => {
    const { cache, builds } = setup();
    const done = cache.prepare(sceneOf(mesh()), new AbortController().signal, async () => { await tick(); throw new Error("no device"); }, Promise.resolve(4));
    await done;
    expect(builds.length).toBe(1);
    expect(builds[0].signal.aborted).toBe(true);
    expect(cache.holdsAnything).toBe(false);
  });

  test("an early BVH counts as held, so eviction lets it go", async () => {
    const { cache, builds } = setup();
    void cache.startEarly(mesh(), Promise.resolve(4));
    await tick();
    expect(cache.holdsAnything).toBe(true);
    cache.release();
    expect(builds[0].signal.aborted).toBe(true);
    expect(cache.holdsAnything).toBe(false);
  });

  test("the clock waits while the engine is about to use the cache", async () => {
    let busy = true;
    const { cache, builds, liveTimers, buffers, rt } = setup({ busy: () => busy });
    const r = render(cache, sceneOf(mesh()), rt("a"));
    await tick();
    builds[0].done.resolve(bvhData());
    await r;
    await tick();
    liveTimers()[0].fn();
    expect(buffers.some((b) => b.destroyed)).toBe(false);
    expect(liveTimers().length).toBe(1);
    busy = false;
    liveTimers()[0].fn();
    expect(buffers.every((b) => b.destroyed)).toBe(true);
  });

  test("a tab hidden while the engine is about to use the cache leaves it on the clock", async () => {
    let busy = true;
    const { cache, builds, liveTimers, buffers, rt, hide } = setup({ busy: () => busy });
    const r = render(cache, sceneOf(mesh()), rt("a"));
    await tick();
    builds[0].done.resolve(bvhData());
    await r;
    await tick();
    hide();
    expect(buffers.some((b) => b.destroyed)).toBe(false);
    // Hidden when the clock is set, too.
    cache.scheduleEviction();
    expect(buffers.some((b) => b.destroyed)).toBe(false);
    busy = false;
    liveTimers().at(-1)!.fn();
    expect(buffers.every((b) => b.destroyed)).toBe(true);
  });

  test("a head start whose device fails leaves the early BVH to a press that is about to use it", async () => {
    let busy = false;
    const { cache, builds } = setup({ busy: () => busy });
    const m = mesh();
    const failing = cache.prepare(sceneOf(m), new AbortController().signal, async () => { throw new Error("no device"); }, Promise.resolve(4));
    busy = true;
    await failing;
    await tick();
    expect(builds.length).toBe(1);
    expect(builds[0].signal.aborted).toBe(false);
    // The same failure with no press waiting stops it.
    busy = false;
    await cache.prepare(sceneOf(m, 1), new AbortController().signal, async () => { throw new Error("no device"); }, Promise.resolve(4));
    await tick();
    expect(builds.every((b) => b.signal.aborted)).toBe(true);
  });

  test("an early BVH nobody takes over (a press cancelled in fits) goes on the clock when it is built", async () => {
    const { cache, builds, liveTimers } = setup();
    void cache.startEarly(mesh(), Promise.resolve(4));
    await tick();
    expect(liveTimers().length).toBe(0);
    builds[0].done.resolve(bvhData());
    await tick();
    expect(liveTimers().map((t) => t.ms)).toEqual([120_000]);
    liveTimers()[0].fn();
    expect(cache.holdsAnything).toBe(false);
  });

  test("a tab shown again rebuilds only what a visible tab would still hold", async () => {
    let clock = 0;
    const { cache, builds, liveTimers, rt, hide, show } = setup({ now: () => clock });
    const scene = sceneOf(mesh());
    const device = rt("a");
    const returning = () => cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4), true);
    // A head start at 0 s, then a photo at 110 s: the clock runs to 230 s.
    const first = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    builds[0].done.resolve(bvhData());
    await first;
    clock = 110_000;
    await render(cache, scene, device);
    await tick();
    // Hidden at 125 s: let go at once. Back at 150 s, before 230 s: built again.
    clock = 125_000;
    hide();
    expect(cache.holdsAnything).toBe(false);
    clock = 150_000;
    show();
    const again = returning();
    await tick();
    expect(builds.length).toBe(2);
    builds[1].done.resolve(bvhData());
    await again;
    expect(cache.holdsAnything).toBe(true);
    // Held only until the clock it replaces would have run out (230 s), not a new 2 min.
    await tick();
    expect(liveTimers().at(-1)?.ms).toBe(80_000);
    // The clock that then runs out lets go; coming back after it builds nothing.
    clock = 230_000;
    liveTimers().at(-1)?.fn();
    expect(cache.holdsAnything).toBe(false);
    await returning();
    await tick();
    expect(builds.length).toBe(2);
    // The cap went with what it held: a later clock (a warm-up's device) runs the full 2 min.
    cache.scheduleEviction();
    expect(liveTimers().at(-1)?.ms).toBe(120_000);
  });

  test("a capped clock that runs out while a press is about to use the cache waits a full clock, not a spin", async () => {
    let clock = 0, busy = false;
    const { cache, builds, liveTimers, rt, hide, show } = setup({ now: () => clock, busy: () => busy });
    const scene = sceneOf(mesh());
    const device = rt("a");
    const first = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4));
    await tick();
    builds[0].done.resolve(bvhData());
    await first;
    await tick();
    clock = 60_000;
    hide();
    clock = 90_000;
    show();
    const again = cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4), true);
    await tick();
    builds[1].done.resolve(bvhData());
    await again;
    await tick();
    expect(liveTimers().at(-1)?.ms).toBe(30_000);
    clock = 120_000;
    busy = true;
    liveTimers().at(-1)?.fn();
    expect(cache.holdsAnything).toBe(true);
    expect(liveTimers().map((t) => t.ms)).toEqual([120_000]);
  });

  test("a head start in a hidden tab builds nothing; the tab coming back builds it", async () => {
    let clock = 0;
    const { cache, builds, liveTimers, rt, hide, show } = setup({ now: () => clock });
    const scene = sceneOf(mesh());
    const device = rt("a");
    const runtime = vi.fn(async () => device);
    hide();
    await cache.prepare(scene, new AbortController().signal, runtime, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(0);
    expect(runtime).not.toHaveBeenCalled();
    // Back within the clock a visible tab would have run: built, and held until that clock would have run out.
    clock = 50_000;
    show();
    const again = cache.prepare(scene, new AbortController().signal, runtime, Promise.resolve(4), true);
    await tick();
    expect(builds.length).toBe(1);
    builds[0].done.resolve(bvhData());
    await again;
    await tick();
    expect(cache.holds(scene)).toBe(true);
    expect(liveTimers().at(-1)?.ms).toBe(70_000);
  });

  test("a tab hidden while its head start waits for the device stops it; back later, it is built", async () => {
    let clock = 0;
    const { cache, builds, rt, hide, show } = setup({ now: () => clock });
    const scene = sceneOf(mesh());
    const device = deferred<CacheRuntime>();
    const prep = cache.prepare(scene, new AbortController().signal, () => device.promise, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(1);
    hide();
    expect(builds[0].signal.aborted).toBe(true);
    device.resolve(rt("a"));
    await prep;
    await tick();
    expect(builds.length).toBe(1);
    expect(cache.holdsAnything).toBe(false);
    clock = 30_000;
    show();
    const again = cache.prepare(scene, new AbortController().signal, async () => rt("a"), Promise.resolve(4), true);
    await tick();
    expect(builds.length).toBe(2);
    builds[1].done.resolve(bvhData());
    await again;
    expect(cache.holds(scene)).toBe(true);
  });

  test("a release during a head start stops it instead of building again what was let go", async () => {
    const { cache, builds, rt } = setup();
    const device = deferred<CacheRuntime>();
    const prep = cache.prepare(sceneOf(mesh()), new AbortController().signal, () => device.promise, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(1);
    // The device was lost, say.
    cache.release();
    device.resolve(rt("a"));
    await prep;
    await tick();
    expect(builds.length).toBe(1);
    expect(cache.holdsAnything).toBe(false);
  });

  test("a clock that held only a device gives a returning tab nothing to rebuild", async () => {
    let clock = 0;
    const { cache, builds, liveTimers, rt, hide, show } = setup({ now: () => clock });
    const scene = sceneOf(mesh());
    const device = rt("a");
    await (async () => { const r = render(cache, scene, device); await tick(); builds[0].done.resolve(bvhData()); await r; })();
    await tick();
    // The photo's clock lets everything go at 120 s.
    clock = 120_000;
    liveTimers().at(-1)!.fn();
    expect(cache.holdsAnything).toBe(false);
    // The engine puts the device alone on a clock; the tab is hidden and shown before it runs out.
    clock = 300_000;
    cache.scheduleEviction();
    hide();
    clock = 310_000;
    show();
    await cache.prepare(scene, new AbortController().signal, async () => device, Promise.resolve(4), true);
    await tick();
    expect(builds.length).toBe(1);
    expect(cache.holdsAnything).toBe(false);
  });

  test("recolouring a palette slot keeps both BVH and shading vertices; changing a slot's layers repacks without BVH rebuild", async () => {
    const { cache, builds, rt, packCount } = setup();
    const m = mesh();
    const device = rt("a");
    const l0 = { count: 1, rough: Float32Array.of(0.3, 0.3, 0.3, 0.3), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const l1 = { count: 1, rough: Float32Array.of(0.6, 0.6, 0.6, 0.6), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const l1Gloss = { count: 1, rough: Float32Array.of(0.15, 0.15, 0.15, 0.15), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const makeScene = (slot1Color: readonly [number, number, number], slot1Layers: typeof l1, withPalette = true): Scene => {
      const s0 = { baseColor: [0.1, 0.1, 0.1], layers: l0, speedGain: 0 };
      const s1 = { baseColor: slot1Color, layers: slot1Layers, speedGain: 0 };
      const material = withPalette ? { ...s0, palette: [s0, s1] } : s0;
      return { ...base, part: { mesh: m, material } as unknown as PartSection };
    };

    const first = makeScene([0.8, 0.1, 0.1], l1);
    const r1 = render(cache, first, device);
    await tick();
    builds[0].done.resolve(bvhData());
    expect((await r1).bvhCached).toBe(false);
    expect(builds.length).toBe(1);
    expect(packCount()).toBe(1);
    const firstVerts = cache.partShading?.vertsBuf as unknown as FakeBuffer;

    const recoloured = makeScene([0.1, 0.2, 0.9], l1);
    expect(cache.holds(recoloured)).toBe(true);
    const r2 = await render(cache, recoloured, device);
    expect(r2.bvhCached).toBe(true);
    expect(builds.length).toBe(1);
    expect(packCount()).toBe(1);
    expect(firstVerts.destroyed).toBe(false);

    const glossChanged = makeScene([0.1, 0.2, 0.9], l1Gloss);
    expect(cache.holds(glossChanged)).toBe(false);
    const r3 = await render(cache, glossChanged, device);
    expect(r3.bvhCached).toBe(true);
    expect(builds.length).toBe(1);
    expect(packCount()).toBe(2);
    expect(firstVerts.destroyed).toBe(true);
    const secondVerts = cache.partShading?.vertsBuf as unknown as FakeBuffer;

    const mono = makeScene([0.1, 0.2, 0.9], l1Gloss, false);
    expect(cache.holds(mono)).toBe(false);
    const r4 = await render(cache, mono, device);
    expect(r4.bvhCached).toBe(true);
    expect(builds.length).toBe(1);
    expect(packCount()).toBe(3);
    expect(secondVerts.destroyed).toBe(true);
  });

  test("a head start edit changing a palette slot's layers supersedes shading while reusing the early BVH", async () => {
    const { cache, builds, rt, packCount } = setup();
    const m = mesh();
    const device = rt("a");
    const signal = new AbortController().signal;
    const l0 = { count: 1, rough: Float32Array.of(0.3, 0.3, 0.3, 0.3), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const l1a = { count: 1, rough: Float32Array.of(0.5, 0.5, 0.5, 0.5), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const l1b = { count: 1, rough: Float32Array.of(0.2, 0.2, 0.2, 0.2), flatten: Float32Array.of(1), heat: Float32Array.of(0) };
    const sceneWith = (l1: typeof l1a): Scene => {
      const s0 = { layers: l0, speedGain: 0 };
      const s1 = { layers: l1, speedGain: 0 };
      return { ...base, part: { mesh: m, material: { ...s0, palette: [s0, s1] } } as unknown as PartSection };
    };
    const first = cache.prepare(sceneWith(l1a), signal, async () => device, Promise.resolve(4));
    await tick();
    const edited = sceneWith(l1b);
    const second = cache.prepare(edited, signal, async () => device, Promise.resolve(4));
    await tick();
    expect(builds.length).toBe(1);
    expect(builds[0].signal.aborted).toBe(false);
    builds[0].done.resolve(bvhData());
    await Promise.all([first, second]);
    expect(builds.length).toBe(1);
    expect(cache.holds(edited)).toBe(true);
    expect(packCount()).toBeGreaterThanOrEqual(1);
  });
});
