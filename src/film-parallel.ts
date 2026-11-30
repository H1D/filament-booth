/**
 * film-parallel.ts: toneMapFrame across a pool of workers, by bands of rows.
 *
 * The page is cross-origin isolated, so the frame, the AgX tables, the
 * un-premultiplied copy the optics sample and the output all live in shared
 * memory and the workers read and write them in place. The whole-frame steps
 * (unpacking and the glare pyramids) run once, here. Every pixel depends only
 * on those and its own coordinates, so the bytes equal toneMapFrame's.
 *
 * Where there is no shared memory or no worker, or the pool fails, it is
 * toneMapFrame on this thread.
 */
import type { FilmOptics } from "./document";
import { prepareToneMap, toneMapFrame, type AgxData, type RadianceFrame } from "./film";
import type { ToneMapBand, ToneMapReply } from "./film-worker";

/** Below this many pixels the pool costs more than it saves (quick looks are 512 px). */
const MIN_PARALLEL_PIXELS = 512 * 1024;
const BANDS_PER_WORKER = 4;

const shared = typeof SharedArrayBuffer !== "undefined" && typeof Worker !== "undefined"
  && (typeof crossOriginIsolated === "undefined" || crossOriginIsolated);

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

interface Pool {
  readonly workers: readonly Worker[];
}
let pool: Pool | null = null;

function workerCount(): number {
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 1;
  return Math.min(8, Math.max(1, hc - 1));
}

function getPool(): Pool {
  pool ??= {
    workers: Array.from({ length: workerCount() }, (_, i) => new Worker(new URL("./film-worker.ts", import.meta.url), { type: "module", name: `film-${i}` })),
  };
  return pool;
}

/** Drops the pool after a failure, so the next photo starts fresh workers. */
function dropPool(): void {
  for (const w of pool?.workers ?? []) w.terminate();
  pool = null;
}

/** Starts the workers now, so the first develop does not wait for their modules to load. */
export function prepareToneMapPool(): void {
  if (shared && workerCount() >= 2) getPool();
}

let nextId = 0;

async function runBands(bands: readonly Omit<ToneMapBand, "id">[]): Promise<void> {
  const { workers } = getPool();
  let next = 0;
  await Promise.all(workers.map((worker) => new Promise<void>((resolve, reject) => {
    const pump = () => {
      if (next >= bands.length) {
        worker.onmessage = null;
        worker.onerror = null;
        resolve();
        return;
      }
      const id = nextId++;
      const band: ToneMapBand = { ...bands[next++], id };
      worker.onmessage = (event: MessageEvent<ToneMapReply>) => {
        const reply = event.data;
        if (reply.id !== id) return;
        if ("error" in reply) reject(new Error(`tone map worker: ${reply.error}`));
        else pump();
      };
      worker.onerror = (event) => { reject(new Error(`tone map worker: ${event.message}`)); };
      worker.postMessage(band);
    };
    pump();
  })));
}

/** toneMapFrame's bytes, computed on the worker pool when that pays. */
export async function toneMapFrameParallel(frame: RadianceFrame, lut: AgxData, optics: FilmOptics): Promise<Uint8ClampedArray> {
  const { width, height } = frame;
  const workers = workerCount();
  if (!shared || workers < 2 || width * height < MIN_PARALLEL_PIXELS) return toneMapFrame(frame, lut, optics);
  try {
    const sharedFrame: RadianceFrame = { width, height, samples: frame.samples, rgba: toShared(frame.rgba) };
    const local = prepareToneMap(sharedFrame, optics, sharedFloats);
    // The glare pyramids are small but each band would get its own copy of a private array.
    const prep = local.glare === null ? local : { ...local, glare: { ...local.glare, tight: toShared(local.glare.tight), wide: toShared(local.glare.wide) } };
    const out = new Uint8ClampedArray(new SharedArrayBuffer(width * height * 4));
    const lutShared = sharedLut(lut);
    const count = Math.min(height, workers * BANDS_PER_WORKER);
    const bands = Array.from({ length: count }, (_, b) => ({
      frame: sharedFrame, lut: lutShared, optics, prep, out,
      y0: Math.floor((b * height) / count), y1: Math.floor(((b + 1) * height) / count),
    }));
    await runBands(bands);
    return out;
  } catch (error) {
    console.error("parallel tone map failed, mapping on the page", error);
    dropPool();
    return toneMapFrame(frame, lut, optics);
  }
}
