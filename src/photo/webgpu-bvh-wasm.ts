/**
 * webgpu-bvh-wasm.ts: WebAssembly SIMD128 loader, shared-memory layout and worker task runner
 * for the parallel SAH-BVH2 builder (compiled from bvh/bvh.rs to public/bvh/bvh-simd.wasm).
 *
 * All workers share one WebAssembly.Memory (backed by a SharedArrayBuffer) and each sets its own
 * `__stack_pointer` global to a private 64 KiB slice, so zero copies happen between workers and
 * WASM. When SIMD128, shared memory, or the 2 GiB linear-memory ceiling is unavailable, callers
 * fall back cleanly to the identical JS implementation in webgpu-bvh.ts.
 */
import {
  BVH_NODE_WORDS,
  MAX_BVH_DEPTH,
  buildSubtree,
  buildSubtreeFrom,
  emptyBins,
  splitRange,
  writeChild,
  type Bins,
  type BinPlan,
  type Hole,
  type SubtreePiece,
} from "./webgpu-bvh";

const BASE = import.meta.env.BASE_URL ?? "/";

/** Matches `-C link-arg=--max-memory=2147483648` in bvh/build.sh (32768 x 64 KiB pages = 2 GiB). */
export const WASM_MAX_PAGES = 32_768;
export const WASM_PAGE_BYTES = 65_536;
export const WASM_MAX_BYTES = WASM_MAX_PAGES * WASM_PAGE_BYTES;

/** Static + default stack region reserved below worker 0's stack (actual __heap_base is ~66 KiB). */
const WORKERS_BASE = 131_072;
const WORKER_STACK_BYTES = 65_536;
const WORKER_SCRATCH_BYTES = 4_096;
const WORKER_HOLES_CAP = 4_096;
const WORKER_HOLES_BYTES = WORKER_HOLES_CAP * 4 * 4;

/** Minimal valid WebAssembly module containing one v128.const instruction, to probe SIMD128. */
const SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x16, 0x01, 0x14, 0x00, 0xfd, 0x0c,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0b,
]);

const alignUp = (n: number, a: number) => Math.ceil(n / a) * a;

export interface BvhWasmExports {
  readonly __stack_pointer: WebAssembly.Global;
  readonly __heap_base: WebAssembly.Global;
  fill_tri_bounds_range(pos: number, idx: number, sorted: number, order: number, start: number, end: number): void;
  bounds_range(sorted: number, start: number, end: number, outF64: number): void;
  centroid_range(sorted: number, start: number, end: number, outF64: number): void;
  bin_range(
    sorted: number, start: number, end: number, activeMask: number,
    cmin0: number, cmin1: number, cmin2: number,
    inv0: number, inv1: number, inv2: number,
    outCounts: number, outBounds: number,
  ): void;
  partition_range(order: number, sorted: number, start: number, end: number, axis: number, split: number, outBounds: number): number;
  split_range(order: number, sorted: number, start: number, end: number, outBounds: number): number;
  build_subtree_from(
    sorted: number, order: number, start: number, end: number,
    maxLeaf: number, depth: number, holeBelow: number,
    nodesOut: number, nodesCap: number, holesOut: number, holesCap: number,
    stackOut: number, outCounts: number,
  ): number;
  reorder_slice(idx: number, out: number, order: number, start: number, end: number): void;
}

export interface BvhWasmLayout {
  readonly pages: number;
  readonly workerStride: number;
  readonly workersBase: number;
  readonly nodesCap: number;
  readonly holesCap: number;
  readonly posOff: number;
  readonly idxOff: number;
  readonly sortedOff: number;
  readonly orderOff: number;
  readonly outOff: number;
  readonly ntris: number;
}

/** Computes byte offsets inside one shared WebAssembly.Memory, or null if it exceeds 2 GiB. */
export function planWasmLayout(
  posByteLength: number,
  idxByteLength: number,
  ntris: number,
  poolSize: number,
  holeBelow: number,
): BvhWasmLayout | null {
  const nodesCap = Math.max(holeBelow + 64, 8_192);
  const nodesBytes = nodesCap * BVH_NODE_WORDS * 4;
  const workerStride = alignUp(WORKER_STACK_BYTES + WORKER_SCRATCH_BYTES + WORKER_HOLES_BYTES + nodesBytes, WASM_PAGE_BYTES);
  const dataBase = WORKERS_BASE + poolSize * workerStride;
  // +16 bytes padding on positions and sorted so v128_load at the last element stays in bounds.
  const posOff = alignUp(dataBase, 16);
  const idxOff = alignUp(posOff + posByteLength + 16, 16);
  const sortedOff = alignUp(idxOff + idxByteLength, 16);
  const orderOff = alignUp(sortedOff + ntris * 6 * 4 + 16, 16);
  const outOff = alignUp(orderOff + ntris * 4, 16);
  const totalBytes = alignUp(outOff + idxByteLength, WASM_PAGE_BYTES);
  if (totalBytes > WASM_MAX_BYTES) return null;
  return {
    pages: totalBytes / WASM_PAGE_BYTES,
    workerStride,
    workersBase: WORKERS_BASE,
    nodesCap,
    holesCap: WORKER_HOLES_CAP,
    posOff,
    idxOff,
    sortedOff,
    orderOff,
    outOff,
    ntris,
  };
}

/** Per-worker private region offsets derived from a shared BvhWasmLayout. */
export function workerRegion(layout: BvhWasmLayout, workerIndex: number): {
  readonly stackTop: number;
  readonly scratchOff: number;
  readonly holesOff: number;
  readonly nodesOff: number;
} {
  const base = layout.workersBase + workerIndex * layout.workerStride;
  const stackTop = base + WORKER_STACK_BYTES;
  const scratchOff = stackTop;
  const holesOff = scratchOff + WORKER_SCRATCH_BYTES;
  const nodesOff = holesOff + WORKER_HOLES_BYTES;
  return { stackTop, scratchOff, holesOff, nodesOff };
}

export interface BvhWasmInit {
  readonly type: "wasm-init";
  readonly module: WebAssembly.Module;
  readonly memory: WebAssembly.Memory;
  readonly stackTop: number;
  readonly scratchOff: number;
  readonly holesOff: number;
  readonly holesCap: number;
  readonly nodesOff: number;
  readonly nodesCap: number;
  readonly posOff: number;
  readonly idxOff: number;
  readonly sortedOff: number;
  readonly orderOff: number;
  readonly outOff: number;
  readonly ntris: number;
}

export type BvhWasmTask =
  | { readonly type: "wasm-fill"; readonly start: number; readonly end: number }
  | { readonly type: "wasm-bounds" | "wasm-centroid"; readonly start: number; readonly end: number }
  | { readonly type: "wasm-bins"; readonly start: number; readonly end: number; readonly plan: BinPlan }
  | { readonly type: "wasm-partition"; readonly start: number; readonly end: number; readonly axis: number; readonly split: number }
  | { readonly type: "wasm-split"; readonly start: number; readonly end: number }
  | { readonly type: "wasm-piece"; readonly start: number; readonly end: number; readonly maxLeaf: number; readonly depth: number; readonly holeBelow: number }
  | { readonly type: "wasm-reorder"; readonly start: number; readonly end: number };

let simdSupported: boolean | null = null;
export function supportsBvhWasm(): boolean {
  if (simdSupported !== null) return simdSupported;
  try {
    simdSupported = typeof WebAssembly === "object"
      && typeof SharedArrayBuffer === "function"
      && WebAssembly.validate(SIMD_PROBE);
  } catch {
    simdSupported = false;
  }
  return simdSupported;
}

let cachedModule: Promise<WebAssembly.Module | null> | null = null;

/** Fetches and compiles public/bvh/bvh-simd.wasm once. Returns null when unavailable. */
export function loadBvhWasm(): Promise<WebAssembly.Module | null> {
  if (!supportsBvhWasm()) return Promise.resolve(null);
  if (typeof fetch !== "function" || typeof location === "undefined" || location.origin === "null") {
    return Promise.resolve(null);
  }
  if (cachedModule !== null) return cachedModule;
  const url = new URL(`${BASE}bvh/bvh-simd.wasm`, location.href).href;
  const pending = fetch(url)
    .then(async (res) => {
      if (!res.ok) return null;
      return WebAssembly.compile(await res.arrayBuffer());
    })
    .catch(() => null);
  cachedModule = pending;
  void pending.then((mod) => {
    if (mod === null && cachedModule === pending) cachedModule = null;
  });
  return pending;
}

/** Starts fetching and compiling the 27 KiB WASM module ahead of the first BVH build. */
export function warmBvhWasm(): void {
  void loadBvhWasm();
}

export interface WasmTaskResult {
  readonly result: unknown;
  readonly transfer?: Transferable[];
}

/** Resumes a partial WASM `build_subtree_from` in JS from its unsplit DFS stack, byte-identically. */
function resumeSubtreeInJs(
  sorted: Float32Array,
  order: Uint32Array,
  initialNodes: Uint32Array,
  doneNodes: number,
  holes: Hole[],
  stackView: Uint32Array,
  remStack: number,
  maxLeaf: number,
  holeBelow: number,
): SubtreePiece {
  let capacity = Math.max(doneNodes + 8, Math.ceil(doneNodes * 1.5));
  let nodesU32 = new Uint32Array(capacity * BVH_NODE_WORDS);
  nodesU32.set(initialNodes);
  let nodesF32 = new Float32Array(nodesU32.buffer);

  const ensureCapacity = (needed: number) => {
    if (needed <= capacity) return;
    while (capacity < needed) capacity = Math.ceil(capacity * 1.5);
    const next = new Uint32Array(capacity * BVH_NODE_WORDS);
    next.set(nodesU32);
    nodesU32 = next;
    nodesF32 = new Float32Array(nodesU32.buffer);
  };

  let nextNode = doneNodes;
  const stack: number[] = [];
  for (let i = 0; i < remStack; i++) {
    const o = i * 4;
    stack.push(stackView[o], stackView[o + 1], stackView[o + 2], stackView[o + 3]);
  }
  const bins = emptyBins();
  const pushSide = (parent: number, side: 0 | 1, s: number, e: number, d: number, b: readonly number[], k: number) => {
    const c = e - s;
    if (c <= maxLeaf || d >= MAX_BVH_DEPTH) {
      writeChild(nodesU32, nodesF32, parent, side, b[k], b[k + 1], b[k + 2], b[k + 3], b[k + 4], b[k + 5], s, c);
      return;
    }
    const child = nextNode++;
    ensureCapacity(nextNode);
    writeChild(nodesU32, nodesF32, parent, side, b[k], b[k + 1], b[k + 2], b[k + 3], b[k + 4], b[k + 5], child, 0);
    if (c < holeBelow) holes.push({ id: child, start: s, end: e, depth: d + 1 });
    else stack.push(child, s, e, d + 1);
  };

  while (stack.length > 0) {
    const d = stack.pop()!;
    const e = stack.pop()!;
    const s = stack.pop()!;
    const nodeIdx = stack.pop()!;
    const split = splitRange(order, sorted, s, e, bins);
    pushSide(nodeIdx, 0, s, split.mid, d, split.bounds, 0);
    pushSide(nodeIdx, 1, split.mid, e, d, split.bounds, 6);
  }

  return { nodes: nodesU32.slice(0, nextNode * BVH_NODE_WORDS), nodeCount: nextNode, holes };
}

/** Instantiates the WASM BVH module against shared memory for one worker and returns its task runner. */
export function createWasmBvhRunner(init: BvhWasmInit): (task: BvhWasmTask) => WasmTaskResult {
  const mem = init.memory;
  const inst = new WebAssembly.Instance(init.module, { env: { memory: mem } });
  const exp = inst.exports as unknown as BvhWasmExports;
  const heapBase = (exp.__heap_base.value as number) >>> 0;
  if (init.stackTop - WORKER_STACK_BYTES < heapBase) {
    throw new Error(`BVH WASM stack (${init.stackTop}) overlaps heap base (${heapBase})`);
  }
  exp.__stack_pointer.value = init.stackTop;

  // Per-worker scratch layout inside [scratchOff .. scratchOff + 4096):
  //   [0..96)      12 x f64 (bounds / centroid / partition / split outputs)
  //   [128..224)   24 x i32 (SAH bin counts)
  //   [256..832)   144 x f32 (SAH bin bounds)
  //   [1024..1036) 3 x u32 ([nodeCount, holeCount, remStack])
  //   [2048..4096) 128 x 4 u32 (remaining DFS stack on capacity overflow)
  const scratchOff = init.scratchOff >>> 0;
  const stackOutOff = scratchOff + 2048;
  const scratchF64 = new Float64Array(mem.buffer, scratchOff, 12);
  const scratchI32 = new Int32Array(mem.buffer, scratchOff + 128, 24);
  const scratchF32 = new Float32Array(mem.buffer, scratchOff + 256, 144);
  const scratchU32 = new Uint32Array(mem.buffer, scratchOff + 1024, 3);
  const scratchStackU32 = new Uint32Array(mem.buffer, stackOutOff, 128 * 4);

  return (task: BvhWasmTask): WasmTaskResult => {
    switch (task.type) {
      case "wasm-fill":
        exp.fill_tri_bounds_range(init.posOff, init.idxOff, init.sortedOff, init.orderOff, task.start, task.end);
        return { result: null };
      case "wasm-bounds":
        exp.bounds_range(init.sortedOff, task.start, task.end, scratchOff);
        return { result: [scratchF64[0], scratchF64[1], scratchF64[2], scratchF64[3], scratchF64[4], scratchF64[5]] };
      case "wasm-centroid":
        exp.centroid_range(init.sortedOff, task.start, task.end, scratchOff);
        return { result: [scratchF64[0], scratchF64[1], scratchF64[2], scratchF64[3], scratchF64[4], scratchF64[5]] };
      case "wasm-bins": {
        const p = task.plan;
        const mask = (p.active[0] ? 1 : 0) | (p.active[1] ? 2 : 0) | (p.active[2] ? 4 : 0);
        exp.bin_range(
          init.sortedOff, task.start, task.end, mask,
          p.cMin[0], p.cMin[1], p.cMin[2],
          p.invSpan[0], p.invSpan[1], p.invSpan[2],
          scratchOff + 128, scratchOff + 256,
        );
        const counts = scratchI32.slice();
        const bounds = scratchF32.slice();
        const bins: Bins = { counts, bounds };
        return { result: bins, transfer: [counts.buffer, bounds.buffer] };
      }
      case "wasm-partition": {
        const mid = exp.partition_range(init.orderOff, init.sortedOff, task.start, task.end, task.axis, task.split, scratchOff) >>> 0;
        return { result: { mid, bounds: Array.from(scratchF64) } };
      }
      case "wasm-split": {
        const mid = exp.split_range(init.orderOff, init.sortedOff, task.start, task.end, scratchOff) >>> 0;
        return { result: { mid, bounds: Array.from(scratchF64) } };
      }
      case "wasm-piece": {
        const status = exp.build_subtree_from(
          init.sortedOff, init.orderOff, task.start, task.end,
          task.maxLeaf, task.depth, task.holeBelow,
          init.nodesOff, init.nodesCap, init.holesOff, init.holesCap,
          stackOutOff, scratchOff + 1024,
        );
        const nodeCount = scratchU32[0];
        const holeCount = scratchU32[1];
        const remStack = scratchU32[2];
        let piece: SubtreePiece;
        if (status === 0) {
          const nodes = new Uint32Array(mem.buffer, init.nodesOff >>> 0, nodeCount * BVH_NODE_WORDS).slice();
          const holes: Hole[] = [];
          if (holeCount > 0) {
            const hView = new Uint32Array(mem.buffer, init.holesOff >>> 0, holeCount * 4);
            for (let i = 0; i < holeCount; i++) {
              const o = i * 4;
              holes.push({ id: hView[o], start: hView[o + 1], end: hView[o + 2], depth: hView[o + 3] });
            }
          }
          piece = { nodes, nodeCount, holes };
        } else {
          // Capacity pre-check fired before mutating any pending node: either run whole piece in JS
          // (when stopped before root split) or resume from the exact unmutated DFS stack.
          const sorted = new Float32Array(mem.buffer, init.sortedOff >>> 0, init.ntris * 6);
          const order = new Uint32Array(mem.buffer, init.orderOff >>> 0, init.ntris);
          if (nodeCount === 0) {
            if (task.end - task.start <= task.maxLeaf) {
              const { nodes, nodeCount: nc } = buildSubtree(sorted, order, task.start, task.end, task.maxLeaf);
              piece = { nodes, nodeCount: nc, holes: [] };
            } else {
              piece = buildSubtreeFrom(sorted, order, task.start, task.end, task.maxLeaf, task.depth, task.holeBelow);
            }
          } else {
            const initialNodes = new Uint32Array(mem.buffer, init.nodesOff >>> 0, nodeCount * BVH_NODE_WORDS);
            const holes: Hole[] = [];
            if (holeCount > 0) {
              const hView = new Uint32Array(mem.buffer, init.holesOff >>> 0, holeCount * 4);
              for (let i = 0; i < holeCount; i++) {
                const o = i * 4;
                holes.push({ id: hView[o], start: hView[o + 1], end: hView[o + 2], depth: hView[o + 3] });
              }
            }
            piece = resumeSubtreeInJs(sorted, order, initialNodes, nodeCount, holes, scratchStackU32, remStack, task.maxLeaf, task.holeBelow);
          }
        }
        // Reorder settled slots; each hole's slots are reordered by the worker that fills it.
        let at = task.start;
        if (piece.holes.length > 0) {
          for (const h of [...piece.holes].sort((a, b) => a.start - b.start)) {
            if (h.start > at) exp.reorder_slice(init.idxOff, init.outOff, init.orderOff, at, h.start);
            at = h.end;
          }
        }
        if (task.end > at) exp.reorder_slice(init.idxOff, init.outOff, init.orderOff, at, task.end);
        return { result: piece, transfer: [piece.nodes.buffer] };
      }
      case "wasm-reorder":
        exp.reorder_slice(init.idxOff, init.outOff, init.orderOff, task.start, task.end);
        return { result: null };
    }
  };
}
