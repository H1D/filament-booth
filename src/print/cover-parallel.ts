/**
 * cover-parallel.ts: coverFaces across workers, each taking a band of heights.
 *
 * A point's cover bits depend only on the extrusions of its own layer and the
 * layers above and below, so the points in height order are cut into bands at
 * height changes and each worker tests one band (cover.ts coverSlots). The
 * centreline and the part's extrusions go to the workers in shared memory. The
 * bits equal coverFaces's; tests/cover.test.ts checks the split against the
 * whole pass. Without workers or shared memory, or on any failure, it is
 * coverFaces on this thread.
 */
import type { Centreline } from "../print";
import { PART } from "./calibration";
import { coverFaces, coverPlan, coverSlots, heightOrder } from "./cover";
import type { Run } from "./gcode";

/** The part's extrusions flattened into shared arrays, as the workers rebuild them. */
export interface SharedRuns {
  readonly feat: readonly string[];
  readonly z: Float64Array;
  /** Run k's points are pts[ptsAt[k] .. ptsAt[k + 1]] (flat x, y), its widths w[wAt[k] .. wAt[k + 1]]. */
  readonly ptsAt: Int32Array;
  readonly pts: Float64Array;
  readonly wAt: Int32Array;
  readonly w: Float64Array;
}

/** One worker's job: the slots [from, to) of the height order. */
export interface CoverBand {
  readonly cl: Centreline;
  readonly H: number;
  readonly runs: SharedRuns;
  readonly order: Uint32Array;
  readonly from: number;
  readonly to: number;
  readonly cover: Uint8Array;
}

const BANDS_PER_WORKER = 3;

/** Below this many points one thread is quicker than starting workers. */
const MIN_PARALLEL_POINTS = 200_000;

const sab = <T extends Float64Array | Float32Array | Int32Array | Uint32Array | Uint16Array | Uint8Array>(make: (b: SharedArrayBuffer) => T, bytes: number): T =>
  make(new SharedArrayBuffer(Math.max(8, bytes)));

function shareRuns(runs: readonly Run[]): SharedRuns {
  const part = runs.filter((r) => r.feat !== null && PART.has(r.feat));
  let np = 0, nw = 0;
  for (const r of part) { np += r.pts.length; nw += r.w.length; }
  const out: SharedRuns = {
    feat: part.map((r) => r.feat as string),
    z: sab((b) => new Float64Array(b), part.length * 8),
    ptsAt: sab((b) => new Int32Array(b), (part.length + 1) * 4), pts: sab((b) => new Float64Array(b), np * 8),
    wAt: sab((b) => new Int32Array(b), (part.length + 1) * 4), w: sab((b) => new Float64Array(b), nw * 8),
  };
  let p = 0, w = 0;
  part.forEach((r, k) => {
    out.z[k] = r.z;
    out.ptsAt[k] = p; out.pts.set(r.pts, p); p += r.pts.length;
    out.wAt[k] = w; out.w.set(r.w, w); w += r.w.length;
  });
  out.ptsAt[part.length] = p;
  out.wAt[part.length] = w;
  return out;
}

/** The runs as cover.ts reads them: points and widths as views of the shared arrays. */
export function runsOf(s: SharedRuns): Run[] {
  return s.feat.map((feat, k) => ({
    feat, layer: 0, z: s.z[k],
    pts: s.pts.subarray(s.ptsAt[k], s.ptsAt[k + 1]) as unknown as number[],
    w: s.w.subarray(s.wAt[k], s.wAt[k + 1]) as unknown as number[],
    v: [],
  }));
}

function shareCentreline(cl: Centreline): Centreline {
  const copy = <T extends Float32Array | Uint16Array | Uint8Array>(src: T, make: (b: SharedArrayBuffer) => T): T => {
    const out = make(new SharedArrayBuffer(Math.max(8, src.byteLength)));
    out.set(src);
    return out;
  };
  return {
    ...cl, cover: undefined,
    p: copy(cl.p, (b) => new Float32Array(b)), zq: copy(cl.zq, (b) => new Uint16Array(b)),
    wq: copy(cl.wq, (b) => new Uint8Array(b)), fl: copy(cl.fl, (b) => new Uint8Array(b)), vq: copy(cl.vq, (b) => new Uint8Array(b)),
  };
}

/** Cuts the height order into about `n` bands of similar size, each ending where the height changes. */
export function bands(cl: Centreline, order: Uint32Array, n: number): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (let b = 1; b <= n && from < order.length; b++) {
    let to = b === n ? order.length : Math.max(from + 1, Math.floor((b * order.length) / n));
    while (to < order.length && to > 0 && cl.zq[order[to]] === cl.zq[order[to - 1]]) to++;
    if (to > from) out.push([from, to]);
    from = to;
  }
  return out;
}

/** What the driver needs of a worker; tests pass stand-ins. */
export type CoverWorker = Pick<Worker, "postMessage" | "terminate" | "addEventListener">;

const browserWorker = (): CoverWorker => new Worker(new URL("./cover-worker.ts", import.meta.url), { type: "module", name: "cover" });

/** coverFaces's bits, worked out on workers when that pays. */
export async function coverFacesParallel(cl: Centreline, runs: readonly Run[], H: number, signal?: AbortSignal, make: () => CoverWorker = browserWorker): Promise<Uint8Array> {
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 1;
  const count = Math.min(8, Math.max(1, hc - 2));
  const canShare = typeof SharedArrayBuffer !== "undefined" && typeof Worker !== "undefined";
  if (!canShare || count < 2 || cl.n < MIN_PARALLEL_POINTS) return coverFaces(cl, runs, H);
  const workers: CoverWorker[] = [];
  try {
    const order = heightOrder(cl);
    const sharedOrder = sab((b) => new Uint32Array(b), order.byteLength);
    sharedOrder.set(order);
    const shared = { cl: shareCentreline(cl), runs: shareRuns(runs), order: sharedOrder, cover: sab((b) => new Uint8Array(b), cl.n) };
    // More bands than workers, handed out as workers come free: the bands' costs differ a lot.
    const parts = bands(cl, order, count * BANDS_PER_WORKER);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(count, parts.length) }, () => new Promise<void>((resolve, reject) => {
      const worker = make();
      workers.push(worker);
      const stop = () => { reject(signal?.reason); };
      signal?.addEventListener("abort", stop, { once: true });
      const send = () => {
        if (next >= parts.length) {
          signal?.removeEventListener("abort", stop);
          resolve();
          return;
        }
        const [from, to] = parts[next++];
        worker.postMessage({ cl: shared.cl, H, runs: shared.runs, order: shared.order, from, to, cover: shared.cover } satisfies CoverBand);
      };
      worker.addEventListener("message", (e: Event) => {
        const data = (e as MessageEvent<{ error?: string }>).data;
        if (data.error) {
          signal?.removeEventListener("abort", stop);
          reject(new Error(`cover worker: ${data.error}`));
        } else {
          send();
        }
      });
      worker.addEventListener("error", (e: Event) => {
        signal?.removeEventListener("abort", stop);
        reject(new Error(`cover worker: ${(e as { message?: string }).message ?? "failed to start"}`));
      });
      send();
    })));
    return new Uint8Array(shared.cover);
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    console.error("cover on workers failed, working it out here", error);
    return coverFaces(cl, runs, H);
  } finally {
    for (const w of workers) w.terminate();
  }
}

/** A worker's plan, kept across the bands it is given for one job (same shared arrays). */
let lastPlan: { readonly key: ArrayBufferLike; readonly plan: ReturnType<typeof coverPlan> } | null = null;

/** One band, as a worker runs it. */
export function runCoverBand(band: CoverBand): void {
  // Each message brings new views of the same shared memory: the job is the buffer, not the view.
  if (lastPlan?.key !== band.cover.buffer) lastPlan = { key: band.cover.buffer, plan: coverPlan(band.cl, runsOf(band.runs), band.H, band.order) };
  if (lastPlan.plan !== null) coverSlots(lastPlan.plan, band.from, band.to, band.cover);
}
