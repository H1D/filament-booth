/**
 * webgpu-runtime.ts: the WebGPU engine's device, kept the way the engine needs it.
 *
 * - One runtime (device and compiled pipelines) at a time, each from a fresh adapter.
 * - A failed attempt destroys the device it made and is remembered: head starts leave WebGPU
 *   alone for retryMs after it, a press always tries again.
 * - A device's lost event only clears the runtime it belongs to.
 * - A device no photo used (only a warm-up or a head start) is dropped when the engine lets its
 *   buffers go, unless something holds it (a press between fits and the render).
 *
 * The adapter, the device and the clock come in through KeeperDeps, so
 * tests/webgpu-runtime.test.ts drives the lifecycle with fakes.
 */

import { duringSetup } from "./setup";

/** What the keeper needs of an adapter: its limits (for the early BVH and fit checks). */
export interface AdapterLike {
  readonly limits: { readonly maxStorageBufferBindingSize: number; readonly maxBufferSize: number };
}

/** What the keeper needs of a device. */
export interface DeviceLike {
  readonly lost: Promise<unknown>;
  destroy(): void;
}

export interface KeeperDeps<A extends AdapterLike, D extends DeviceLike, R> {
  /** A new adapter, or null when there is none. */
  readonly requestAdapter: () => Promise<A | null>;
  /** The device from `adapter`; `made` is called with it at once, before the pipelines compile. */
  readonly requestDevice: (adapter: A) => Promise<D>;
  /** The runtime on `device` (compiles the pipelines). */
  readonly build: (device: D, adapter: A) => Promise<R>;
  /** The engine lets go of what it built on a device that was lost. */
  readonly onLost: () => void;
  readonly now: () => number;
  readonly retryMs: number;
}

export class GpuKeeper<A extends AdapterLike, D extends DeviceLike, R extends { readonly device: D }> {
  readonly #deps: KeeperDeps<A, D, R>;
  #adapter: Promise<A> | null = null;
  #runtime: Promise<R> | null = null;
  #device: D | null = null;
  #used = false;
  #holding = 0;
  #failedAt = -Infinity;
  /** Attempts dropUnused let go of: their failures say nothing of the device in use now. */
  readonly #dropped = new WeakSet<Promise<R>>();

  constructor(deps: KeeperDeps<A, D, R>) {
    this.#deps = deps;
  }

  /** A runtime exists or is on its way. */
  get started(): boolean {
    return this.#runtime !== null;
  }

  /** The last attempt failed less than retryMs ago. */
  get failedRecently(): boolean {
    return this.#deps.now() - this.#failedAt < this.#deps.retryMs;
  }

  /** Something is about to use the device (a press between fits and the render). */
  get holding(): boolean {
    return this.#holding > 0;
  }

  /** The adapter, for its limits. The next runtime asks for a fresh one. */
  adapter(): Promise<A> {
    if (this.#adapter !== null) return this.#adapter;
    const asked: Promise<A> = duringSetup("WebGPU adapter request", () => this.#deps.requestAdapter()).then((a) => {
      if (a === null) throw new Error("no WebGPU adapter");
      return a;
    }).catch((error: unknown) => {
      // Only this request: a newer one asked for meanwhile stays.
      if (this.#adapter === asked) this.#adapter = null;
      throw error;
    });
    this.#adapter = asked;
    return asked;
  }

  /** The runtime, made once and kept until dropped or lost. */
  runtime(): Promise<R> {
    if (this.#runtime !== null) return this.#runtime;
    let made: D | null = null;
    // Set before any await inside reads it.
    let attempt: Promise<R> | null = null;
    attempt = (async () => {
      this.#used = false;
      // A fresh adapter for every device. Keep its limits for subsequent checks, so another
      // photo on a working device never has to wait on a second adapter request.
      this.#adapter = null;
      const adapter = await this.adapter();
      const device = await duringSetup("WebGPU device request", () => this.#deps.requestDevice(adapter), undefined, (d) => d.destroy());
      made = device;
      // A runtime dropped while it was being made is not the current one: its device must not be taken for it.
      if (this.#runtime === attempt) this.#device = device;
      void device.lost.then(() => {
        // Only this runtime's own device: a dropped one's event must not clear a newer runtime.
        if (this.#device !== device) return;
        this.#device = null;
        this.#adapter = null;
        this.#runtime = null;
        this.#deps.onLost();
      });
      return duringSetup("WebGPU pipeline compilation", () => this.#deps.build(device, adapter));
    })().catch((error: unknown) => {
      if (this.#runtime === attempt) {
        this.#runtime = null;
        this.#adapter = null;
      }
      // Any failure starts the back-off (a device lost while its pipelines compiled included) but a dropped attempt's.
      if (attempt === null || !this.#dropped.has(attempt)) this.#failedAt = this.#deps.now();
      // A device whose pipelines failed is of no use; let it go now.
      if (made !== null && this.#device === made) this.#device = null;
      (made as D | null)?.destroy();
      throw error;
    });
    this.#runtime = attempt;
    return attempt;
  }

  /** A photo is rendering on the device: it stays for the tab, as it always has. */
  markUsed(): void {
    this.#used = true;
  }

  /** Runs `work` with the device held: dropUnused leaves it alone meanwhile. */
  async hold<T>(work: () => Promise<T>): Promise<T> {
    this.#holding++;
    try {
      return await work();
    } finally {
      this.#holding--;
    }
  }

  /** Takes a hold the caller gives back with release(); for a hold that ends inside another function. */
  take(): { release(): void } {
    this.#holding++;
    let done = false;
    return { release: () => { if (!done) { done = true; this.#holding--; } } };
  }

  /** Drops a device no photo used, unless `busy` or a hold says it is about to be. */
  dropUnused(busy: boolean): void {
    if (this.#used || this.#runtime === null || busy || this.#holding > 0) return;
    const dropped = this.#runtime;
    this.#dropped.add(dropped);
    this.#adapter = null;
    this.#runtime = null;
    this.#device = null;
    void dropped.then((rt) => { rt.device.destroy(); }, () => {});
  }
}
