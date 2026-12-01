/**
 * develop.ts: a finished frame to its PNG. AgX with the film's look and optics
 * (film.ts), sRGB, then PNG.
 *
 * The tone map runs on a pool of workers by bands of rows. The page is
 * cross-origin isolated, so the frame, the AgX tables, the un-premultiplied
 * copy the optics sample and the output all live in shared memory and the
 * workers read and write them in place. The whole-frame steps (unpacking and
 * the glare pyramids) run once, here. Every pixel depends only on those and its
 * own coordinates, so the bytes equal toneMapFrame's.
 *
 * A pool serves one develop and is then terminated, like every other worker
 * here. PHOTO starts it when pressed (startDevelopWorkers), so it is up by the
 * time sampling ends. Where there is no shared memory or no worker, or the pool
 * fails, the tone map runs on the page.
 */
import type { FilmOptics } from "./document";
import { loadAgx, paint, prepareToneMap, toneMapFrame, type AgxData, type RadianceFrame } from "./film";
import type { ToneMapBand, ToneMapReply } from "./film-worker";
import type { FilmSection } from "./scene";
import { measureStage } from "./timing";

/** Below this many pixels the pool costs more than it saves (quick looks are 512 px). */
const MIN_PARALLEL_PIXELS = 512 * 1024;
const BANDS_PER_WORKER = 4;
/** Far longer than any one band takes (a 1600 px film's bands take tens of milliseconds). */
const POOL_SILENCE_MS = 30_000;

/** What a pool needs of a worker. A Worker has it; tests pass stand-ins. */
export type BandWorker = Pick<Worker, "postMessage" | "terminate" | "addEventListener" | "removeEventListener">;
export type MakeBandWorker = (index: number) => BandWorker;

const browserWorker: MakeBandWorker = (i) => new Worker(new URL("./film-worker.ts", import.meta.url), { type: "module", name: `film-${i}` });

const canShare = (): boolean => typeof SharedArrayBuffer !== "undefined" && typeof Worker !== "undefined"
  && (typeof crossOriginIsolated === "undefined" || crossOriginIsolated);

function workerCount(): number {
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 1;
  return Math.min(8, Math.max(1, hc - 1));
}

const sharedFloats = (length: number): Float32Array => new Float32Array(new SharedArrayBuffer(length * 4));

function toShared(src: Float32Array): Float32Array {
  if (src.buffer instanceof SharedArrayBuffer) return src;
  const out = sharedFloats(src.length);
  out.set(src);
  return out;
}

/** Each loaded look's tables, copied to shared memory once. */
const sharedLuts = new WeakMap<AgxData, AgxData>();
function sharedLut(lut: AgxData): AgxData {
  let s = sharedLuts.get(lut);
  if (!s) {
    s = { ...lut, base: toShared(lut.base), pre: lut.pre === null ? null : { size: lut.pre.size, values: toShared(lut.pre.values) } };
    sharedLuts.set(lut, s);
  }
  return s;
}

/** Workers for one develop. A worker that fails to load marks the whole pool failed. */
class Pool {
  readonly workers: BandWorker[] = [];
  #failure: Error | null = null;
  #onFailure: ((error: Error) => void) | null = null;

  constructor(make: MakeBandWorker, count: number) {
    const fail = (event: Event) => {
      const { message } = event as { message?: unknown };
      this.#failure ??= new Error(`tone map worker: ${typeof message === "string" && message !== "" ? message : `${event.type}, it may not have loaded`}`);
      this.#onFailure?.(this.#failure);
    };
    try {
      for (let i = 0; i < count; i++) {
        const worker = make(i);
        worker.addEventListener("error", fail);
        worker.addEventListener("messageerror", fail);
        this.workers.push(worker);
      }
    } catch (error) {
      // The workers already made would otherwise run on with no pool to close them.
      this.close();
      throw error;
    }
  }

  /** Rejects as soon as any worker fails, including before this was called. */
  failure(): Promise<never> {
    return new Promise<never>((_, reject) => {
      if (this.#failure !== null) reject(this.#failure);
      else this.#onFailure = reject;
    });
  }

  close(): void {
    this.#onFailure = null;
    for (const w of this.workers) w.terminate();
  }
}

/** The pool startDevelopWorkers made for the next develop, if any. The develop takes it; a photo that ends without one closes it. */
let waiting: Pool | null = null;

function takeWaiting(): Pool | null {
  const pool = waiting;
  waiting = null;
  return pool;
}

/** Closes the workers startDevelopWorkers started, for a photo that ended without developing. */
export function closeDevelopWorkers(): void {
  takeWaiting()?.close();
}

/** Starts the next develop's workers now, for a film of `pixels`, so the develop does not wait for them to load. */
export function startDevelopWorkers(pixels: number, make: MakeBandWorker = browserWorker): void {
  if (waiting !== null || !canShare() || workerCount() < 2 || pixels < MIN_PARALLEL_PIXELS) return;
  try {
    waiting = new Pool(make, workerCount());
  } catch (error) {
    console.error("could not start the tone map workers", error);
  }
}

let nextId = 0;

async function runBands(pool: Pool, bands: readonly Omit<ToneMapBand, "id">[]): Promise<void> {
  let next = 0;
  // A worker that dies without an error event would hold the develop forever: POOL_SILENCE_MS with no
  // band finished anywhere gives the frame to the page instead. Every finished band restarts the clock.
  let stalled: (error: Error) => void = () => {};
  const stall = new Promise<never>((_, reject) => { stalled = reject; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { stalled(new Error("tone map workers went silent")); }, POOL_SILENCE_MS);
  };
  const all = Promise.all(pool.workers.map((worker) => new Promise<void>((resolve, reject) => {
    let id = -1;
    const onMessage = (event: Event) => {
      const reply = (event as MessageEvent<ToneMapReply>).data;
      if (reply.id !== id) return;
      heard();
      if ("error" in reply) {
        worker.removeEventListener("message", onMessage);
        reject(new Error(`tone map worker: ${reply.error}`));
      } else {
        pump();
      }
    };
    const pump = () => {
      if (next >= bands.length) {
        worker.removeEventListener("message", onMessage);
        resolve();
        return;
      }
      id = nextId++;
      worker.postMessage({ ...bands[next++], id } satisfies ToneMapBand);
    };
    worker.addEventListener("message", onMessage);
    pump();
  })));
  heard();
  try {
    await Promise.race([all, pool.failure(), stall]);
  } finally {
    clearTimeout(timer);
  }
}

/** One tone map at a time: each takes the waiting pool or makes its own, and closes it after. */
let queue: Promise<unknown> = Promise.resolve();

/** toneMapFrame's bytes, computed on a pool of workers when that pays. */
export function toneMapFrameParallel(frame: RadianceFrame, lut: AgxData, optics: FilmOptics, make: MakeBandWorker = browserWorker): Promise<Uint8ClampedArray> {
  const run = queue.then(() => toneMapOnPool(frame, lut, optics, make));
  queue = run.catch(() => {});
  return run;
}

async function toneMapOnPool(frame: RadianceFrame, lut: AgxData, optics: FilmOptics, make: MakeBandWorker): Promise<Uint8ClampedArray> {
  const { width, height } = frame;
  const count = workerCount();
  if (!canShare() || count < 2 || width * height < MIN_PARALLEL_PIXELS) return toneMapFrame(frame, lut, optics);
  let pool: Pool | null = null;
  try {
    pool = takeWaiting() ?? new Pool(make, count);
    const sharedFrame: RadianceFrame = { width, height, samples: frame.samples, rgba: toShared(frame.rgba) };
    const local = prepareToneMap(sharedFrame, optics, sharedFloats);
    // The glare pyramids are small, but each band would get its own copy of a private array.
    const prep = local.glare === null ? local : { ...local, glare: { ...local.glare, tight: toShared(local.glare.tight), wide: toShared(local.glare.wide) } };
    const out = new Uint8ClampedArray(new SharedArrayBuffer(width * height * 4));
    const lutShared = sharedLut(lut);
    const bandCount = Math.min(height, pool.workers.length * BANDS_PER_WORKER);
    const bands = Array.from({ length: bandCount }, (_, b) => ({
      frame: sharedFrame, lut: lutShared, optics, prep, out,
      y0: Math.floor((b * height) / bandCount), y1: Math.floor(((b + 1) * height) / bandCount),
    }));
    await runBands(pool, bands);
    return out;
  } catch (error) {
    console.error("parallel tone map failed, mapping on the page", error);
    // Stop the workers first: a stalled one must not compete with the page for the CPU.
    pool?.close();
    pool = null;
    return toneMapFrame(frame, lut, optics);
  } finally {
    pool?.close();
  }
}

/**
 * AgX with the film's look, sRGB encode, PNG. A transparent film keeps alpha;
 * an opaque one is written fully opaque. Loads the look's LUT files on first use.
 * Denoising happens before this, in the photo desk (src/photo/denoise.ts).
 */
export async function develop(frame: RadianceFrame, film: FilmSection): Promise<Blob> {
  const lut = await loadAgx(film.look);
  const tToneMap = performance.now();
  const rgba = await toneMapFrameParallel(frame, lut, film.optics);
  if (!film.transparent) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  measureStage("tonemap", tToneMap);
  const tEncode = performance.now();
  const png = await paint(frame.width, frame.height, rgba).convertToBlob({ type: "image/png" });
  measureStage("encode", tEncode);
  return png;
}
