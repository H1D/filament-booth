/**
 * webgpu-bvh-parallel.ts: the BVH of a large mesh, built across Web Workers (webgpu-bvh-worker.ts)
 * over shared memory, with the same bytes as the one-thread builder in webgpu-bvh.ts.
 *
 * The top levels split the largest range first, their passes shared out to the workers, until there
 * are about 4 jobs per worker; each job becomes a subtree. A job's subtree starts as soon as the top
 * levels can no longer split it, and is built in pieces: its first levels, then its smaller ranges
 * (holes) on whichever workers are free, put back in buildSubtree's numbering by stitchSubtree.
 * buildBvhSplitSync runs the same steps on one thread for tests/webgpu-bvh.test.ts.
 */
import { measureStage } from "../timing";
import {
  loadBvhWasm,
  planWasmLayout,
  workerRegion,
  type BvhWasmInit,
  type BvhWasmLayout,
  type BvhWasmTask,
} from "./webgpu-bvh-wasm";
import {
  BVH_NODE_WORDS,
  DEFAULT_MAX_LEAF,
  MAX_BVH_DEPTH,
  PARALLEL_THRESHOLD_TRIS,
  SHARED_SPLIT_MIN_TRIS,
  writeChild,
  fillTriBoundsRange,
  boundsRange,
  centroidRange,
  mergeBounds,
  emptyBins,
  binPlan,
  binRange,
  mergeBins,
  chooseSplit,
  partitionRange,
  splitRange,
  finishSplit,
  buildSubtree,
  buildSubtreeFrom,
  stitchedCount,
  stitchSubtree,
  reorderSlice,
  buildBvhSync,
  type BvhData,
  type BvhBuildOptions,
  type Bins,
  type BinPlan,
  type Split,
  type SubtreePiece,
} from "./webgpu-bvh";

interface TopJob {
  readonly parentNode: number;
  readonly side: 0 | 1;
  readonly start: number;
  readonly end: number;
  readonly depth: number;
  readonly bounds: readonly number[];
  /** 0 for the left child's bounds in `bounds`, 6 for the right's. */
  readonly at: number;
}

/** One job's subtree: its first piece and that piece's holes, filled. */
interface BuiltSubtree {
  readonly piece: SubtreePiece;
  readonly filled: readonly SubtreePiece[];
}

/** Where the top levels and the subtrees run: this thread for tests, workers for photos. */
interface SplitRunner {
  bounds(start: number, end: number): Promise<number[]>;
  split(start: number, end: number): Promise<Split>;
  /** A job's subtree, started as soon as the top levels can no longer split the job. */
  subtree(start: number, end: number): Promise<BuiltSubtree>;
}

const splittable = (job: TopJob, maxLeaf: number): boolean => job.end - job.start > maxLeaf && job.depth < MAX_BVH_DEPTH - 2;

/**
 * Whether the top levels can still split `job`. They split the largest splittable job, one at a
 * time, `left` more times. Each of those takes away at most one of the splittable jobs larger than
 * `job` (its children may be larger too), so with at least `left` of them now, every remaining split
 * goes to one of them and `job` is never split: it is final, and its subtree can start.
 */
function isFinal(job: TopJob, active: readonly TopJob[], left: number, maxLeaf: number): boolean {
  if (!splittable(job, maxLeaf)) return true;
  const size = job.end - job.start;
  let larger = 0;
  for (const other of active) if (other !== job && splittable(other, maxLeaf) && other.end - other.start > size) larger++;
  return larger >= left;
}

/**
 * The top levels split the largest range first until there are about 4 jobs per worker, and the
 * jobs become subtrees. `targetJobs` fixes where the top ends, and so which ranges count their
 * depth from 1 again; it must stay 4 * workers for the tree to stay the same. A job's subtree
 * starts as soon as isFinal says the top levels will not split it, while they go on with the rest.
 */
async function buildSplit(ntris: number, maxLeaf: number, targetJobs: number, run: SplitRunner, signal?: AbortSignal, pause?: () => Promise<void>, onTopDone?: () => void): Promise<{
  nodes: Uint32Array; nodeCount: number; rootMin: [number, number, number]; rootMax: [number, number, number];
  /** Slot ranges the top levels made leaves of: no subtree covers them. */
  leaves: [number, number][];
}> {
  const topNodesF32 = new Float32Array(new ArrayBuffer(256 * BVH_NODE_WORDS * 4));
  const topNodesU32 = new Uint32Array(topNodesF32.buffer);
  let topCount = 0;
  const allocTopNode = () => {
    if (topCount * BVH_NODE_WORDS >= topNodesU32.length) throw new Error("top-level BVH overflow");
    return topCount++;
  };
  const subtrees = new Map<TopJob, Promise<BuiltSubtree>>();
  const start = (job: TopJob) => {
    if (subtrees.has(job)) return;
    const built = run.subtree(job.start, job.end);
    // Awaited below; until then a failure must not count as unhandled.
    built.catch(() => {});
    subtrees.set(job, built);
  };
  const [rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ] = await run.bounds(0, ntris);
  const active: TopJob[] = [];
  const readyLeaves: TopJob[] = [];
  const startFinals = () => {
    const left = targetJobs - (active.length + readyLeaves.length);
    if (left <= 0) return;
    for (const job of active) if (!subtrees.has(job) && isFinal(job, active, left, maxLeaf)) start(job);
  };
  {
    const root = allocTopNode();
    const split = await run.split(0, ntris);
    active.push(
      { parentNode: root, side: 0, start: 0, end: split.mid, depth: 1, bounds: split.bounds, at: 0 },
      { parentNode: root, side: 1, start: split.mid, end: ntris, depth: 1, bounds: split.bounds, at: 6 },
    );
    startFinals();
  }

  while (active.length + readyLeaves.length < targetJobs) {
    if (signal?.aborted) throw signal.reason;
    let bestIdx = -1;
    let bestCount = maxLeaf;
    for (let i = 0; i < active.length; i++) {
      const j = active[i];
      const c = j.end - j.start;
      if (c > bestCount && j.depth < MAX_BVH_DEPTH - 2) {
        bestCount = c;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const job = active.splice(bestIdx, 1)[0];
    if (subtrees.has(job)) throw new Error("BVH top levels split a job whose subtree had started");
    const child = allocTopNode();
    const b = job.bounds, k = job.at;
    writeChild(topNodesU32, topNodesF32, job.parentNode, job.side, b[k], b[k + 1], b[k + 2], b[k + 3], b[k + 4], b[k + 5], child, 0);
    const split = await run.split(job.start, job.end);
    for (const sub of [
      { parentNode: child, side: 0 as const, start: job.start, end: split.mid, depth: job.depth + 1, bounds: split.bounds, at: 0 },
      { parentNode: child, side: 1 as const, start: split.mid, end: job.end, depth: job.depth + 1, bounds: split.bounds, at: 6 },
    ]) {
      if (sub.end - sub.start <= maxLeaf) readyLeaves.push(sub);
      else active.push(sub);
    }
    startFinals();
  }
  onTopDone?.();

  for (const leaf of readyLeaves) {
    const b = leaf.bounds, k = leaf.at;
    writeChild(topNodesU32, topNodesF32, leaf.parentNode, leaf.side, b[k], b[k + 1], b[k + 2], b[k + 3], b[k + 4], b[k + 5], leaf.start, leaf.end - leaf.start);
  }

  // The rest are final now. Largest first, so no worker is left with a big one at the end.
  for (const job of [...active].sort((a, b) => (b.end - b.start) - (a.end - a.start))) start(job);
  const built = await Promise.all(active.map((job) => subtrees.get(job)!));
  if (signal?.aborted) throw signal.reason;

  let totalNodes = topCount;
  for (const st of built) totalNodes += stitchedCount(st.piece, st.filled);
  const allNodes = new Uint32Array(totalNodes * BVH_NODE_WORDS);
  allNodes.set(topNodesU32.subarray(0, topCount * BVH_NODE_WORDS), 0);
  const fView = new Float32Array(allNodes.buffer);
  let cursor = topCount;
  for (let i = 0; i < active.length; i++) {
    const job = active[i];
    const st = built[i];
    stitchSubtree(st.piece, st.filled, allNodes, cursor);
    // Point parent slot to subtree root node at `cursor`.
    const parentBase = job.parentNode * BVH_NODE_WORDS + job.side * 8;
    const b = job.bounds, k = job.at;
    fView[parentBase + 0] = b[k];
    fView[parentBase + 1] = b[k + 1];
    fView[parentBase + 2] = b[k + 2];
    allNodes[parentBase + 3] = cursor;
    fView[parentBase + 4] = b[k + 3];
    fView[parentBase + 5] = b[k + 4];
    fView[parentBase + 6] = b[k + 5];
    allNodes[parentBase + 7] = 0;
    cursor += stitchedCount(st.piece, st.filled);
    if (pause && i + 1 < active.length) await pause();
  }
  // Stopped while the page took turns stitching.
  if (signal?.aborted) throw signal.reason;
  return { nodes: allNodes, nodeCount: totalNodes, rootMin: [rMinX, rMinY, rMinZ], rootMax: [rMaxX, rMaxY, rMaxZ], leaves: readyLeaves.map((l) => [l.start, l.end]) };
}

/** A job's subtree as one piece, or, with `holeBelow`, a first piece and its holes. */
function subtreeOnThisThread(sorted: Float32Array, order: Uint32Array, start: number, end: number, maxLeaf: number, holeBelow: number): BuiltSubtree {
  if (end - start <= maxLeaf) {
    const { nodes, nodeCount } = buildSubtree(sorted, order, start, end, maxLeaf);
    return { piece: { nodes, nodeCount, holes: [] }, filled: [] };
  }
  const piece = buildSubtreeFrom(sorted, order, start, end, maxLeaf, 1, holeBelow);
  return { piece, filled: piece.holes.map((h) => buildSubtreeFrom(sorted, order, h.start, h.end, maxLeaf, h.depth, 0)) };
}

/**
 * buildBvhParallel's tree for `workerCount` workers, built on this thread. Tests compare it with
 * the reference builder; photos use the parallel build, which runs the same steps. Each subtree is
 * built the moment its job is final, as the parallel build may, and in pieces with `holeBelow`.
 */
export async function buildBvhSplitSync(positions: Float32Array, indices: Uint32Array, workerCount: number, maxLeaf = DEFAULT_MAX_LEAF, chunks = 1, holeBelow = 0): Promise<BvhData> {
  const ntris = indices.length / 3;
  const sorted = new Float32Array(ntris * 6);
  const order = new Uint32Array(ntris);
  fillTriBoundsRange(positions, indices, sorted, order, 0, ntris);
  const ranges = (start: number, end: number) => chunkRanges(start, end, chunks);
  const run: SplitRunner = {
    bounds: async (start, end) => {
      const parts = ranges(start, end).map(([s, e]) => boundsRange(sorted, s, e));
      for (let i = 1; i < parts.length; i++) mergeBounds(parts[0], parts[i]);
      return parts[0];
    },
    split: async (start, end) => {
      const c = ranges(start, end).map(([s, e]) => centroidRange(sorted, s, e));
      for (let i = 1; i < c.length; i++) mergeBounds(c[0], c[i]);
      const plan = binPlan(c[0]);
      const bins = ranges(start, end).map(([s, e]) => { const b = emptyBins(); binRange(sorted, s, e, plan, b); return b; });
      for (let i = 1; i < bins.length; i++) mergeBins(bins[0], bins[i]);
      const { axis, split } = chooseSplit(c[0], bins[0]);
      return finishSplit(sorted, start, end, axis >= 0 ? partitionRange(order, sorted, start, end, axis, split) : null);
    },
    // Built at once, inside the top levels' loop: a job the top split later would come out wrong.
    subtree: async (start, end) => subtreeOnThisThread(sorted, order, start, end, maxLeaf, holeBelow),
  };
  const { nodes, nodeCount, rootMin, rootMax } = await buildSplit(ntris, maxLeaf, workerCount * 4, run);
  const reorderedIndices = new Uint32Array(ntris * 3);
  reorderSlice(indices, reorderedIndices, order, 0, ntris);
  return { nodes, nodeCount, rootMin, rootMax, reorderedIndices, triOrder: order };
}

/** [start, end) cut into `n` runs in slot order (fewer when the range is short). */
function chunkRanges(start: number, end: number, n: number): [number, number][] {
  const len = end - start;
  const count = Math.max(1, Math.min(n, len));
  return Array.from({ length: count }, (_, i) => [start + Math.floor((i * len) / count), start + Math.floor(((i + 1) * len) / count)]);
}

// ---- workers ----------------------------------------------------------------------------------

/** Messages to webgpu-bvh-worker.ts. Every array is a view of shared memory. */
export type BvhTask =
  | { readonly type: "fill"; readonly positions: Float32Array; readonly indices: Uint32Array; readonly sorted: Float32Array; readonly order: Uint32Array; readonly start: number; readonly end: number }
  | { readonly type: "bounds" | "centroid"; readonly sorted: Float32Array; readonly start: number; readonly end: number }
  | { readonly type: "bins"; readonly sorted: Float32Array; readonly start: number; readonly end: number; readonly plan: BinPlan }
  | { readonly type: "partition"; readonly sorted: Float32Array; readonly order: Uint32Array; readonly start: number; readonly end: number; readonly axis: number; readonly split: number }
  | { readonly type: "split"; readonly sorted: Float32Array; readonly order: Uint32Array; readonly start: number; readonly end: number }
  | { readonly type: "piece"; readonly indices: Uint32Array; readonly out: Uint32Array; readonly sorted: Float32Array; readonly order: Uint32Array; readonly start: number; readonly end: number; readonly maxLeaf: number; readonly depth: number; readonly holeBelow: number }
  | { readonly type: "reorder"; readonly indices: Uint32Array; readonly out: Uint32Array; readonly order: Uint32Array; readonly start: number; readonly end: number };

/** What a worker does with one task. Exported for the worker; the build calls it through workers. */
export function runBvhTask(task: BvhTask): unknown {
  switch (task.type) {
    case "fill":
      fillTriBoundsRange(task.positions, task.indices, task.sorted, task.order, task.start, task.end);
      return null;
    case "bounds":
      return boundsRange(task.sorted, task.start, task.end);
    case "centroid":
      return centroidRange(task.sorted, task.start, task.end);
    case "bins": {
      const bins = emptyBins();
      binRange(task.sorted, task.start, task.end, task.plan, bins);
      return bins;
    }
    case "partition":
      return partitionRange(task.order, task.sorted, task.start, task.end, task.axis, task.split);
    case "split":
      return splitRange(task.order, task.sorted, task.start, task.end, emptyBins());
    case "piece": {
      let piece: SubtreePiece;
      if (task.end - task.start <= task.maxLeaf) {
        const { nodes, nodeCount } = buildSubtree(task.sorted, task.order, task.start, task.end, task.maxLeaf);
        piece = { nodes, nodeCount, holes: [] };
      } else {
        piece = buildSubtreeFrom(task.sorted, task.order, task.start, task.end, task.maxLeaf, task.depth, task.holeBelow);
      }
      // The slots this piece settled; each hole's are reordered by the piece that fills it.
      let at = task.start;
      for (const h of [...piece.holes].sort((a, b) => a.start - b.start)) {
        reorderSlice(task.indices, task.out, task.order, at, h.start);
        at = h.end;
      }
      reorderSlice(task.indices, task.out, task.order, at, task.end);
      return piece;
    }
    case "reorder":
      reorderSlice(task.indices, task.out, task.order, task.start, task.end);
      return null;
  }
}

/** A worker's error event as an Error; one that failed to load has no message. */
function workerError(e: Event): Error {
  const { message } = e as { message?: unknown };
  return new Error(`BVH worker: ${typeof message === "string" && message !== "" ? message : `${e.type}, it may not have loaded`}`);
}

/** Task classes, most urgent first: the top levels hold everything up, then pieces that make holes. */
const URGENT_TOP = 3, URGENT_FIRST_PIECE = 2, URGENT_HOLE = 1;
/** Workers kept free for the top levels' passes while they run: a subtree piece cannot be stopped. */
const KEPT_FOR_TOP = 4;

/** Resolves with `work` or rejects immediately if `signal` aborts, without cancelling `work`. */
function raceAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => { reject(signal.reason); };
    signal.addEventListener("abort", onAbort);
    work.then(resolve, reject).finally(() => { signal.removeEventListener("abort", onAbort); });
  });
}

/**
 * Parallel SAH BVH2 build across Web Workers using SharedArrayBuffer when available and
 * `ntris >= PARALLEL_THRESHOLD_TRIS`, falling back cleanly to buildBvhSync otherwise.
 * The tree equals buildBvhSplitSync's for the same worker count.
 */
export async function buildBvhParallel(
  positions: Float32Array,
  indices: Uint32Array,
  options: BvhBuildOptions = {},
): Promise<BvhData> {
  const maxLeaf = options.maxLeaf ?? DEFAULT_MAX_LEAF;
  const signal = options.signal;
  if (signal?.aborted) throw signal.reason;
  const ntris = indices.length / 3;
  const hc = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 1;
  // The tree depends on where the top levels stop, about 4 jobs per worker of a pool capped at 8;
  // that cap stays so a photo stays the same. The passes and subtrees may use every free thread.
  const workerCount = Math.min(8, Math.max(1, hc - 1));
  const poolSize = Math.max(1, hc - 1);
  if (ntris < PARALLEL_THRESHOLD_TRIS || typeof SharedArrayBuffer === "undefined" || typeof Worker === "undefined" || workerCount <= 1) {
    return buildBvhSync(positions, indices, options);
  }
  // Subtrees are cut into about 8 holes per thread, so the last ones to finish are short.
  const holeBelow = Math.max(PARALLEL_THRESHOLD_TRIS / 4, Math.ceil(ntris / (poolSize * 8)));

  // Prefer the SIMD128 WASM path over one shared WebAssembly.Memory when available and within 2 GiB.
  const wasmMod = await raceAbort(loadBvhWasm(), signal);
  if (signal?.aborted) throw signal.reason;
  let wasm: { readonly module: WebAssembly.Module; readonly memory: WebAssembly.Memory; readonly layout: BvhWasmLayout } | null = null;
  if (wasmMod !== null) {
    const layout = planWasmLayout(positions.byteLength, indices.byteLength, ntris, poolSize, holeBelow);
    if (layout !== null) {
      try {
        // Reserve only the exact pages needed (never grows), avoiding 2 GiB VA pressure per build.
        const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
        wasm = { module: wasmMod, memory, layout };
      } catch {
        wasm = null;
      }
    }
  }

  let sharedPositions: Float32Array;
  let sharedIndices: Uint32Array;
  let sorted: Float32Array;
  let order: Uint32Array;
  let out: Uint32Array;
  if (wasm !== null) {
    const buf = wasm.memory.buffer;
    sharedPositions = new Float32Array(buf, wasm.layout.posOff, positions.length);
    sharedIndices = new Uint32Array(buf, wasm.layout.idxOff, indices.length);
    sorted = new Float32Array(buf, wasm.layout.sortedOff, ntris * 6);
    order = new Uint32Array(buf, wasm.layout.orderOff, ntris);
    out = new Uint32Array(buf, wasm.layout.outOff, indices.length);
  } else {
    const shared = <T extends Float32Array | Uint32Array>(make: (sab: SharedArrayBuffer) => T, bytes: number): T => make(new SharedArrayBuffer(bytes));
    sharedPositions = shared((b) => new Float32Array(b), positions.byteLength);
    sharedIndices = shared((b) => new Uint32Array(b), indices.byteLength);
    sorted = shared((b) => new Float32Array(b), ntris * 6 * 4);
    order = shared((b) => new Uint32Array(b), ntris * 4);
    out = shared((b) => new Uint32Array(b), indices.byteLength);
  }
  const COPY_SLICE = 1 << 22;
  const copyIn = async (dst: Float32Array | Uint32Array, src: Float32Array | Uint32Array) => {
    for (let a = 0; a < src.length; a += COPY_SLICE) {
      if (signal?.aborted) throw signal.reason;
      dst.set(src.subarray(a, Math.min(src.length, a + COPY_SLICE)), a);
      if (options.pause && a + COPY_SLICE < src.length) await options.pause();
    }
  };

  type PoolTask = BvhTask | BvhWasmTask;
  const workers: Worker[] = [];
  /** Tasks waiting for a worker; a free worker takes the most urgent, then the largest. */
  const waiting: { task: PoolTask; urgency: number; size: number; resolve: (result: unknown) => void; reject: (reason: unknown) => void }[] = [];
  const idle: Worker[] = [];
  const running = new Set<(reason: unknown) => void>();
  const failAll = (reason: unknown) => {
    for (const w of waiting.splice(0)) w.reject(reason);
    for (const reject of [...running]) reject(reason);
    running.clear();
  };
  const terminateAll = () => {
    for (const w of workers) w.terminate();
    workers.length = 0;
    idle.length = 0;
    failAll(signal?.reason ?? new Error("BVH build stopped"));
  };
  signal?.addEventListener("abort", terminateAll);
  let topRunning = true;
  /** Why the last worker went, for tasks submitted after. */
  let failure: Error | null = null;
  /** A worker that failed is not given more work; with none left, nothing would run what waits. */
  const dropWorker = (worker: Worker, error: Error) => {
    const at = workers.indexOf(worker);
    if (at >= 0) workers.splice(at, 1);
    const free = idle.indexOf(worker);
    if (free >= 0) idle.splice(free, 1);
    worker.terminate();
    if (workers.length === 0) {
      failure = error;
      failAll(error);
    }
  };
  const dispatch = () => {
    while (idle.length > 0 && waiting.length > 0) {
      let best = 0;
      for (let i = 1; i < waiting.length; i++) {
        const a = waiting[i], b = waiting[best];
        if (a.urgency > b.urgency || (a.urgency === b.urgency && a.size > b.size)) best = i;
      }
      if (topRunning && waiting[best].urgency < URGENT_TOP && idle.length <= KEPT_FOR_TOP) break;
      const job = waiting.splice(best, 1)[0];
      const worker = idle.pop()!;
      let settled = false;
      const settle = () => { settled = true; running.delete(job.reject); };
      running.add(job.reject);
      worker.onmessage = (e: MessageEvent<{ readonly result: unknown } | { readonly error: string } | { readonly initError: string }>) => {
        if (settled) return;
        const msg = e.data;
        if ("initError" in msg) {
          // A pipelined wasm-init failed: retire this worker and re-queue the unrun job onto a healthy one.
          settle();
          const error = new Error(msg.initError);
          dropWorker(worker, error);
          if (workers.length === 0) job.reject(error);
          else {
            waiting.push(job);
            dispatch();
          }
          return;
        }
        settle();
        idle.push(worker);
        if ("error" in msg) job.reject(new Error(msg.error));
        else job.resolve(msg.result);
        dispatch();
      };
      worker.onerror = (e) => {
        const error = workerError(e);
        // Between tasks the worker only leaves the pool.
        if (!settled) {
          settle();
          job.reject(error);
        }
        dropWorker(worker, error);
      };
      worker.postMessage(job.task);
    }
  };
  /** Runs `task` on the next free worker it is due to. */
  const submit = <T>(task: PoolTask, urgency: number, size = 0): Promise<T> => {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (workers.length === 0) return Promise.reject(failure ?? new Error("BVH build stopped"));
    return new Promise<T>((resolve, reject) => {
      waiting.push({ task, urgency, size, resolve: resolve as (result: unknown) => void, reject });
      dispatch();
    });
  };
  /** Runs tasks across the workers; results keep task order. */
  const runOnWorkers = <T>(tasks: readonly PoolTask[], urgency = URGENT_TOP): Promise<T[]> => Promise.all(tasks.map((task) => submit<T>(task, urgency)));
  // A pass is cut for the workers free to take it (the bounds and bins it merges are the same however it is cut).
  const chunks = (start: number, end: number) => chunkRanges(start, end, topRunning ? Math.max(KEPT_FOR_TOP, idle.length) : workers.length);

  try {
    // The workers load their script (and instantiate WASM when enabled) while the mesh is copied
    // into shared memory. One that fails to load leaves the pool; with none left the build fails.
    for (let i = 0; i < poolSize; i++) {
      const worker = new Worker(new URL("./webgpu-bvh-worker.ts", import.meta.url), { type: "module", name: `bvh-${i}` });
      worker.onerror = (e) => { dropWorker(worker, workerError(e)); };
      if (wasm !== null) {
        worker.onmessage = (e: MessageEvent<{ readonly initError?: string; readonly error?: string }>) => {
          const msg = e.data?.initError ?? e.data?.error;
          if (msg) dropWorker(worker, new Error(msg));
        };
        const r = workerRegion(wasm.layout, i);
        const init: BvhWasmInit = {
          type: "wasm-init",
          module: wasm.module,
          memory: wasm.memory,
          stackTop: r.stackTop,
          scratchOff: r.scratchOff,
          holesOff: r.holesOff,
          holesCap: wasm.layout.holesCap,
          nodesOff: r.nodesOff,
          nodesCap: wasm.layout.nodesCap,
          posOff: wasm.layout.posOff,
          idxOff: wasm.layout.idxOff,
          sortedOff: wasm.layout.sortedOff,
          orderOff: wasm.layout.orderOff,
          outOff: wasm.layout.outOff,
          ntris,
        };
        worker.postMessage(init);
      }
      workers.push(worker);
      idle.push(worker);
    }
    await copyIn(sharedPositions, positions);
    await copyIn(sharedIndices, indices);
    if (signal?.aborted) throw signal.reason;
    const tFill = performance.now();
    await runOnWorkers(
      chunks(0, ntris).map(([start, end]): PoolTask =>
        wasm !== null
          ? { type: "wasm-fill", start, end }
          : { type: "fill", positions: sharedPositions, indices: sharedIndices, sorted, order, start, end }),
    );
    measureStage("bvh-bounds", tFill);

    const tTop = performance.now();
    let tSub = tTop;
    const runner: SplitRunner = {
      bounds: async (start, end) => {
        const parts = await runOnWorkers<number[]>(
          chunks(start, end).map(([s, e]): PoolTask =>
            wasm !== null ? { type: "wasm-bounds", start: s, end: e } : { type: "bounds", sorted, start: s, end: e }),
        );
        for (let i = 1; i < parts.length; i++) mergeBounds(parts[0], parts[i]);
        return parts[0];
      },
      split: async (start, end) => {
        if (end - start < SHARED_SPLIT_MIN_TRIS) {
          const task: PoolTask = wasm !== null
            ? { type: "wasm-split", start, end }
            : { type: "split", sorted, order, start, end };
          return (await runOnWorkers<Split>([task]))[0];
        }
        const c = await runOnWorkers<number[]>(
          chunks(start, end).map(([s, e]): PoolTask =>
            wasm !== null ? { type: "wasm-centroid", start: s, end: e } : { type: "centroid", sorted, start: s, end: e }),
        );
        for (let i = 1; i < c.length; i++) mergeBounds(c[0], c[i]);
        const plan = binPlan(c[0]);
        const bins = await runOnWorkers<Bins>(
          chunks(start, end).map(([s, e]): PoolTask =>
            wasm !== null ? { type: "wasm-bins", start: s, end: e, plan } : { type: "bins", sorted, start: s, end: e, plan }),
        );
        for (let i = 1; i < bins.length; i++) mergeBins(bins[0], bins[i]);
        const { axis, split } = chooseSplit(c[0], bins[0]);
        const parted = axis >= 0
          ? (await runOnWorkers<{ mid: number; bounds: number[] }>([
            wasm !== null
              ? { type: "wasm-partition", start, end, axis, split }
              : { type: "partition", sorted, order, start, end, axis, split },
          ]))[0]
          : null;
        if (parted !== null && parted.mid > start && parted.mid < end) return parted;
        const mid = (start + end) >>> 1;
        return { mid, bounds: [...await runner.bounds(start, mid), ...await runner.bounds(mid, end)] };
      },
      subtree: async (start, end) => {
        const firstTask: PoolTask = wasm !== null
          ? { type: "wasm-piece", start, end, maxLeaf, depth: 1, holeBelow }
          : { type: "piece", indices: sharedIndices, out, sorted, order, start, end, maxLeaf, depth: 1, holeBelow };
        const piece = await submit<SubtreePiece>(firstTask, URGENT_FIRST_PIECE, end - start);
        const filled = await Promise.all(piece.holes.map((h) =>
          submit<SubtreePiece>(
            wasm !== null
              ? { type: "wasm-piece", start: h.start, end: h.end, maxLeaf, depth: h.depth, holeBelow: 0 }
              : { type: "piece", indices: sharedIndices, out, sorted, order, start: h.start, end: h.end, maxLeaf, depth: h.depth, holeBelow: 0 },
            URGENT_HOLE,
            h.end - h.start,
          )));
        return { piece, filled };
      },
    };
    const onTopDone = () => {
      topRunning = false;
      dispatch();
      measureStage("bvh-top", tTop);
      tSub = performance.now();
    };
    const { nodes, nodeCount, rootMin, rootMax, leaves } = await buildSplit(ntris, maxLeaf, workerCount * 4, runner, signal, options.pause, onTopDone);
    measureStage("bvh-subtrees", tSub);

    // Triangles the top levels left as leaves are in no subtree; reorder their indices too.
    const tCompact = performance.now();
    if (leaves.length > 0) {
      await runOnWorkers(
        leaves.map(([start, end]): PoolTask =>
          wasm !== null ? { type: "wasm-reorder", start, end } : { type: "reorder", indices: sharedIndices, out, order, start, end }),
      );
    }
    // Detach triOrder from the large shared WebAssembly.Memory so PartBlasGpu doesn't retain it;
    // reorderedIndices is uploaded to the GPU and discarded right after buildBvhParallel returns.
    const triOrder = wasm !== null ? order.slice() : order;
    measureStage("bvh-compact", tCompact);
    // The shared arrays are handed over as they are: the workers are gone, so no one else writes them.
    return { nodes, nodeCount, rootMin, rootMax, reorderedIndices: out, triOrder };
  } finally {
    signal?.removeEventListener("abort", terminateAll);
    terminateAll();
  }
}

