/**
 * webgpu-bvh.ts: compact 64-byte dual-AABB SAH BVH2 builder for WebGPU path tracing.
 *
 * Each node (16 x 32-bit words) holds the AABBs and child descriptors of both children:
 *   word  0..2 : lMin (f32x3)   word  3 : left   (node index if lCount == 0, else first tri)
 *   word  4..6 : lMax (f32x3)   word  7 : lCount (0 internal, >0 leaf tri count)
 *   word  8..10: rMin (f32x3)   word 11 : right  (node index if rCount == 0, else first tri)
 *   word 12..14: rMax (f32x3)   word 15 : rCount (0 internal, >0 leaf tri count)
 *
 * Leaves reference contiguous slices of `reorderedIndices` so GPU traversal needs no extra
 * indirection table. Large meshes partition at the top via SAH and build disjoint subtrees in
 * parallel across Web Workers over a SharedArrayBuffer (webgpu-bvh-parallel.ts).
 *
 * While building, `sorted` keeps each triangle's bounds at the slot `order` gives it, and a
 * partition swaps both, so every pass reads memory front to back. A split is three passes
 * (centroid bounds, binning on all three axes at once, partition with the children's bounds),
 * and in the top levels the first two are shared out to the workers. The splits, the swaps
 * and so the tree are the same as the one-pass-per-question builder this replaced, byte for
 * byte (tests/webgpu-bvh.test.ts checks it against tests/support/bvh-reference.ts).
 */

export const BVH_NODE_WORDS = 16;
export const BVH_EMPTY_CHILD = 0xffffffff;
export const DEFAULT_MAX_LEAF = 4;
export const MAX_BVH_DEPTH = 60;
const SAH_BINS = 8;
export const PARALLEL_THRESHOLD_TRIS = 65_536;
/** Top-level ranges smaller than this are split in one piece by one worker. */
export const SHARED_SPLIT_MIN_TRIS = 131_072;

export interface BvhData {
  /** 16 x 32-bit words per internal node (node 0 is root). */
  readonly nodes: Uint32Array;
  /** Triangles reordered by leaf order (3 u32 per triangle). */
  readonly reorderedIndices: Uint32Array;
  /** Original triangle index per slot in reorderedIndices (useful for per-triangle material lookup). */
  readonly triOrder: Uint32Array;
  readonly nodeCount: number;
  readonly rootMin: readonly [number, number, number];
  readonly rootMax: readonly [number, number, number];
}

export interface BvhBuildOptions {
  readonly maxLeaf?: number;
  readonly signal?: AbortSignal;
  /** Given, the page gets a turn between the slices of the copies the build makes on it. */
  readonly pause?: () => Promise<void>;
}

export const INF = 1e30;

export function writeChild(
  nodesU32: Uint32Array,
  nodesF32: Float32Array,
  nodeIndex: number,
  side: 0 | 1,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  indexOrStart: number,
  count: number,
): void {
  const base = nodeIndex * BVH_NODE_WORDS + side * 8;
  nodesF32[base + 0] = minX;
  nodesF32[base + 1] = minY;
  nodesF32[base + 2] = minZ;
  nodesU32[base + 3] = indexOrStart;
  nodesF32[base + 4] = maxX;
  nodesF32[base + 5] = maxY;
  nodesF32[base + 6] = maxZ;
  nodesU32[base + 7] = count;
}

function surfaceArea(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): number {
  const dx = Math.max(0, maxX - minX);
  const dy = Math.max(0, maxY - minY);
  const dz = Math.max(0, maxZ - minZ);
  return 2 * (dx * dy + dy * dz + dz * dx);
}

/**
 * Sets order[t] = t and writes [minX, minY, minZ, maxX, maxY, maxZ] of triangle t at slot t
 * of `sorted`, for [triStart, triEnd).
 */
export function fillTriBoundsRange(
  positions: Float32Array,
  indices: Uint32Array,
  sorted: Float32Array,
  order: Uint32Array,
  triStart: number,
  triEnd: number,
): void {
  for (let t = triStart; t < triEnd; t++) {
    order[t] = t;
    const i0 = indices[t * 3 + 0] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    const o = t * 6;
    sorted[o + 0] = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    sorted[o + 1] = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    sorted[o + 2] = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    sorted[o + 3] = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    sorted[o + 4] = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    sorted[o + 5] = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
  }
}

/** [minX, minY, minZ, maxX, maxY, maxZ] over slots [start, end). Ties keep the first slot's value. */
export function boundsRange(sorted: Float32Array, start: number, end: number): number[] {
  let minX = INF, minY = INF, minZ = INF;
  let maxX = -INF, maxY = -INF, maxZ = -INF;
  for (let o = start * 6, e = end * 6; o < e; o += 6) {
    if (sorted[o + 0] < minX) minX = sorted[o + 0];
    if (sorted[o + 1] < minY) minY = sorted[o + 1];
    if (sorted[o + 2] < minZ) minZ = sorted[o + 2];
    if (sorted[o + 3] > maxX) maxX = sorted[o + 3];
    if (sorted[o + 4] > maxY) maxY = sorted[o + 4];
    if (sorted[o + 5] > maxZ) maxZ = sorted[o + 5];
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

/** Bounds of the triangle centroids over slots [start, end), as boundsRange lays them out. */
export function centroidRange(sorted: Float32Array, start: number, end: number): number[] {
  let cMinX = INF, cMinY = INF, cMinZ = INF;
  let cMaxX = -INF, cMaxY = -INF, cMaxZ = -INF;
  for (let o = start * 6, e = end * 6; o < e; o += 6) {
    const cx = 0.5 * (sorted[o + 0] + sorted[o + 3]);
    const cy = 0.5 * (sorted[o + 1] + sorted[o + 4]);
    const cz = 0.5 * (sorted[o + 2] + sorted[o + 5]);
    if (cx < cMinX) cMinX = cx;
    if (cy < cMinY) cMinY = cy;
    if (cz < cMinZ) cMinZ = cz;
    if (cx > cMaxX) cMaxX = cx;
    if (cy > cMaxY) cMaxY = cy;
    if (cz > cMaxZ) cMaxZ = cz;
  }
  return [cMinX, cMinY, cMinZ, cMaxX, cMaxY, cMaxZ];
}

/** Merges bounds of a later run of slots into `into`. In slot order this equals one pass. */
export function mergeBounds(into: number[], later: readonly number[]): void {
  for (let k = 0; k < 3; k++) if (later[k] < into[k]) into[k] = later[k];
  for (let k = 3; k < 6; k++) if (later[k] > into[k]) into[k] = later[k];
}

/**
 * SAH bins of the three axes. counts[axis * 8 + bin]; bounds[(axis * 8 + bin) * 6 + k] holds
 * min x, y, z then max x, y, z. Float32 like the single-axis bins they replace, which matters:
 * an empty bin's 1e30 rounds to a float above INF.
 */
export interface Bins {
  readonly counts: Int32Array;
  readonly bounds: Float32Array;
}

export function emptyBins(bins: Bins = { counts: new Int32Array(3 * SAH_BINS), bounds: new Float32Array(3 * SAH_BINS * 6) }): Bins {
  bins.counts.fill(0);
  for (let b = 0; b < 3 * SAH_BINS; b++) {
    bins.bounds.fill(INF, b * 6, b * 6 + 3);
    bins.bounds.fill(-INF, b * 6 + 3, b * 6 + 6);
  }
  return bins;
}

/** The axes worth binning for these centroid bounds, with each one's start and bins per metre. */
export interface BinPlan {
  readonly active: readonly [boolean, boolean, boolean];
  readonly cMin: readonly [number, number, number];
  readonly invSpan: readonly [number, number, number];
}

export function binPlan(c: readonly number[]): BinPlan {
  const span = [c[3] - c[0], c[4] - c[1], c[5] - c[2]];
  const active = span.map((s) => s > 1e-12) as [boolean, boolean, boolean];
  return {
    active,
    cMin: [c[0], c[1], c[2]],
    invSpan: span.map((s, a) => (active[a] ? SAH_BINS / s : 0)) as [number, number, number],
  };
}

/** Adds slots [start, end) to `bins` on each active axis of `plan`, in one pass. */
export function binRange(sorted: Float32Array, start: number, end: number, plan: BinPlan, bins: Bins): void {
  const { counts, bounds } = bins;
  for (let axis = 0; axis < 3; axis++) {
    if (!plan.active[axis]) continue;
    const cMin = plan.cMin[axis], invSpan = plan.invSpan[axis];
    // One axis at a time over the same contiguous slots: the bounds stay in cache across the three.
    for (let o = start * 6, e = end * 6; o < e; o += 6) {
      const c = 0.5 * (sorted[o + axis] + sorted[o + 3 + axis]);
      let b = ((c - cMin) * invSpan) | 0;
      if (b < 0) b = 0;
      else if (b >= SAH_BINS) b = SAH_BINS - 1;
      const slot = axis * SAH_BINS + b;
      counts[slot]++;
      const q = slot * 6;
      if (sorted[o + 0] < bounds[q + 0]) bounds[q + 0] = sorted[o + 0];
      if (sorted[o + 1] < bounds[q + 1]) bounds[q + 1] = sorted[o + 1];
      if (sorted[o + 2] < bounds[q + 2]) bounds[q + 2] = sorted[o + 2];
      if (sorted[o + 3] > bounds[q + 3]) bounds[q + 3] = sorted[o + 3];
      if (sorted[o + 4] > bounds[q + 4]) bounds[q + 4] = sorted[o + 4];
      if (sorted[o + 5] > bounds[q + 5]) bounds[q + 5] = sorted[o + 5];
    }
  }
}

/** Merges the bins of a later run of slots into `into`. In slot order this equals one pass. */
export function mergeBins(into: Bins, later: Bins): void {
  for (let s = 0; s < 3 * SAH_BINS; s++) {
    into.counts[s] += later.counts[s];
    const q = s * 6;
    for (let k = 0; k < 3; k++) if (later.bounds[q + k] < into.bounds[q + k]) into.bounds[q + k] = later.bounds[q + k];
    for (let k = 3; k < 6; k++) if (later.bounds[q + k] > into.bounds[q + k]) into.bounds[q + k] = later.bounds[q + k];
  }
}

const leftArea = new Float32Array(SAH_BINS - 1);
const leftCount = new Int32Array(SAH_BINS - 1);

/** The cheapest SAH plane over the binned axes, in axis order, or axis -1 when none splits. */
export function chooseSplit(c: readonly number[], bins: Bins): { readonly axis: number; readonly split: number } {
  let bestAxis = -1;
  let bestSplit = 0;
  let bestCost = INF;
  const { counts, bounds } = bins;
  for (let axis = 0; axis < 3; axis++) {
    const span = c[3 + axis] - c[axis];
    if (!(span > 1e-12)) continue;
    const cMin = c[axis];
    const base = axis * SAH_BINS;

    let minX = INF, minY = INF, minZ = INF, maxX = -INF, maxY = -INF, maxZ = -INF, acc = 0;
    for (let b = 0; b < SAH_BINS - 1; b++) {
      const q = (base + b) * 6;
      acc += counts[base + b];
      if (bounds[q + 0] < minX) minX = bounds[q + 0];
      if (bounds[q + 1] < minY) minY = bounds[q + 1];
      if (bounds[q + 2] < minZ) minZ = bounds[q + 2];
      if (bounds[q + 3] > maxX) maxX = bounds[q + 3];
      if (bounds[q + 4] > maxY) maxY = bounds[q + 4];
      if (bounds[q + 5] > maxZ) maxZ = bounds[q + 5];
      leftCount[b] = acc;
      leftArea[b] = acc > 0 ? surfaceArea(minX, minY, minZ, maxX, maxY, maxZ) : 0;
    }

    minX = INF; minY = INF; minZ = INF; maxX = -INF; maxY = -INF; maxZ = -INF; acc = 0;
    for (let b = SAH_BINS - 1; b >= 1; b--) {
      const q = (base + b) * 6;
      acc += counts[base + b];
      if (bounds[q + 0] < minX) minX = bounds[q + 0];
      if (bounds[q + 1] < minY) minY = bounds[q + 1];
      if (bounds[q + 2] < minZ) minZ = bounds[q + 2];
      if (bounds[q + 3] > maxX) maxX = bounds[q + 3];
      if (bounds[q + 4] > maxY) maxY = bounds[q + 4];
      if (bounds[q + 5] > maxZ) maxZ = bounds[q + 5];
      const lc = leftCount[b - 1];
      if (lc === 0 || acc === 0) continue;
      const ra = surfaceArea(minX, minY, minZ, maxX, maxY, maxZ);
      const cost = lc * leftArea[b - 1] + acc * ra;
      if (cost < bestCost) {
        bestCost = cost;
        bestAxis = axis;
        bestSplit = cMin + (b / SAH_BINS) * span;
      }
    }
  }
  return { axis: bestAxis, split: bestSplit };
}

/**
 * Partitions slots [start, end) about `split` on `axis`, moving each slot's bounds with its
 * triangle, and returns mid with both children's bounds (12 numbers: left then right). The
 * swaps are the original builder's, so the permutation is too. Left slots settle front to
 * back and right slots back to front; the right side's `<=` keeps, among equal values, the
 * value of the lowest slot, as a front-to-back pass would.
 */
export function partitionRange(order: Uint32Array, sorted: Float32Array, start: number, end: number, axis: number, split: number): { mid: number; bounds: number[] } {
  let lMinX = INF, lMinY = INF, lMinZ = INF, lMaxX = -INF, lMaxY = -INF, lMaxZ = -INF;
  let rMinX = INF, rMinY = INF, rMinZ = INF, rMaxX = -INF, rMaxY = -INF, rMaxZ = -INF;
  let lo = start;
  let hi = end - 1;
  while (lo <= hi) {
    const o = lo * 6;
    const c = 0.5 * (sorted[o + axis] + sorted[o + 3 + axis]);
    if (c < split) {
      if (sorted[o + 0] < lMinX) lMinX = sorted[o + 0];
      if (sorted[o + 1] < lMinY) lMinY = sorted[o + 1];
      if (sorted[o + 2] < lMinZ) lMinZ = sorted[o + 2];
      if (sorted[o + 3] > lMaxX) lMaxX = sorted[o + 3];
      if (sorted[o + 4] > lMaxY) lMaxY = sorted[o + 4];
      if (sorted[o + 5] > lMaxZ) lMaxZ = sorted[o + 5];
      lo++;
    } else {
      const h = hi * 6;
      const tmp = order[lo];
      order[lo] = order[hi];
      order[hi] = tmp;
      const b0 = sorted[o], b1 = sorted[o + 1], b2 = sorted[o + 2], b3 = sorted[o + 3], b4 = sorted[o + 4], b5 = sorted[o + 5];
      sorted[o] = sorted[h]; sorted[o + 1] = sorted[h + 1]; sorted[o + 2] = sorted[h + 2];
      sorted[o + 3] = sorted[h + 3]; sorted[o + 4] = sorted[h + 4]; sorted[o + 5] = sorted[h + 5];
      sorted[h] = b0; sorted[h + 1] = b1; sorted[h + 2] = b2; sorted[h + 3] = b3; sorted[h + 4] = b4; sorted[h + 5] = b5;
      // Read back through the array: the float32 values, as a later pass would see them.
      if (sorted[h + 0] <= rMinX) rMinX = sorted[h + 0];
      if (sorted[h + 1] <= rMinY) rMinY = sorted[h + 1];
      if (sorted[h + 2] <= rMinZ) rMinZ = sorted[h + 2];
      if (sorted[h + 3] >= rMaxX) rMaxX = sorted[h + 3];
      if (sorted[h + 4] >= rMaxY) rMaxY = sorted[h + 4];
      if (sorted[h + 5] >= rMaxZ) rMaxZ = sorted[h + 5];
      hi--;
    }
  }
  return { mid: lo, bounds: [lMinX, lMinY, lMinZ, lMaxX, lMaxY, lMaxZ, rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ] };
}

export interface Split {
  readonly mid: number;
  /** Left child bounds then right child bounds. */
  readonly bounds: readonly number[];
}

/** One SAH split of slots [start, end) on this thread. */
export function splitRange(order: Uint32Array, sorted: Float32Array, start: number, end: number, bins: Bins): Split {
  const c = centroidRange(sorted, start, end);
  emptyBins(bins);
  binRange(sorted, start, end, binPlan(c), bins);
  const { axis, split } = chooseSplit(c, bins);
  return finishSplit(sorted, start, end, axis >= 0 ? partitionRange(order, sorted, start, end, axis, split) : null);
}

/** The median fallback when the plane left one side empty or there was no plane. */
export function finishSplit(sorted: Float32Array, start: number, end: number, parted: { mid: number; bounds: number[] } | null): Split {
  if (parted !== null && parted.mid > start && parted.mid < end) return parted;
  const mid = (start + end) >>> 1;
  return { mid, bounds: [...boundsRange(sorted, start, mid), ...boundsRange(sorted, mid, end)] };
}

/** Builds a flat dual-AABB BVH2 over slots [triStart, triEnd). Returns the allocated node buffer and node count. */
export function buildSubtree(
  sorted: Float32Array,
  order: Uint32Array,
  triStart: number,
  triEnd: number,
  maxLeaf = DEFAULT_MAX_LEAF,
): { readonly nodes: Uint32Array; readonly nodeCount: number; readonly rootMin: [number, number, number]; readonly rootMax: [number, number, number] } {
  const ntris = triEnd - triStart;
  const [rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ] = boundsRange(sorted, triStart, triEnd);
  if (ntris <= maxLeaf) {
    const nodesU32 = new Uint32Array(BVH_NODE_WORDS);
    const nodesF32 = new Float32Array(nodesU32.buffer);
    writeChild(nodesU32, nodesF32, 0, 0, rMinX, rMinY, rMinZ, rMaxX, rMaxY, rMaxZ, triStart, Math.max(1, ntris));
    writeChild(nodesU32, nodesF32, 0, 1, INF, INF, INF, -INF, -INF, -INF, BVH_EMPTY_CHILD, 0);
    return { nodes: nodesU32, nodeCount: 1, rootMin: [rMinX, rMinY, rMinZ], rootMax: [rMaxX, rMaxY, rMaxZ] };
  }
  const { nodes, nodeCount } = buildSubtreeFrom(sorted, order, triStart, triEnd, maxLeaf, 1, 0);
  return { nodes, nodeCount, rootMin: [rMinX, rMinY, rMinZ], rootMax: [rMaxX, rMaxY, rMaxZ] };
}

/** A range buildSubtreeFrom left for later: its node in the piece, its slots, and the depth it was pushed with. */
export interface Hole {
  readonly id: number;
  readonly start: number;
  readonly end: number;
  readonly depth: number;
}

/** Part of a subtree: its nodes, numbered from its root as 0, and the holes it left (none when it is whole). */
export interface SubtreePiece {
  readonly nodes: Uint32Array;
  readonly nodeCount: number;
  readonly holes: readonly Hole[];
}

/**
 * buildSubtree's steps for a node that was pushed at `depth` over more than maxLeaf slots, as node 0.
 * With `holeBelow` > 0, an inner node over fewer slots than that is given its number but not split:
 * it is left as a hole, which buildSubtreeFrom finishes on its own (in another worker), and
 * stitchSubtree puts the pieces back in buildSubtree's numbering. Every split is the same, since a
 * split only reads and reorders its own slots.
 */
export function buildSubtreeFrom(
  sorted: Float32Array,
  order: Uint32Array,
  triStart: number,
  triEnd: number,
  maxLeaf: number,
  depth: number,
  holeBelow: number,
): SubtreePiece {
  const ntris = triEnd - triStart;
  // With median fallback on coincident centroids, tree depth <= log2(ntris) and internal nodes <= max(1, ntris).
  let capacity = Math.max(4, Math.min(ntris + 4, Math.ceil((ntris / Math.max(1, maxLeaf * 0.5)) * 1.25) + 8));
  let nodesU32 = new Uint32Array(capacity * BVH_NODE_WORDS);
  let nodesF32 = new Float32Array(nodesU32.buffer);

  const ensureCapacity = (needed: number) => {
    if (needed <= capacity) return;
    while (capacity < needed) capacity = Math.ceil(capacity * 1.5);
    const next = new Uint32Array(capacity * BVH_NODE_WORDS);
    next.set(nodesU32);
    nodesU32 = next;
    nodesF32 = new Float32Array(nodesU32.buffer);
  };

  const bins = emptyBins();
  let nextNode = 1;
  const holes: Hole[] = [];
  // Stack entries: [parentNode, start, end, depth]
  const stack: number[] = [];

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

  const rootSplit = splitRange(order, sorted, triStart, triEnd, bins);
  pushSide(0, 0, triStart, rootSplit.mid, depth, rootSplit.bounds, 0);
  pushSide(0, 1, rootSplit.mid, triEnd, depth, rootSplit.bounds, 6);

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

/** How many nodes a piece and its finished holes come to (each hole's node 0 is the piece's node for it). */
export function stitchedCount(piece: SubtreePiece, filled: readonly SubtreePiece[]): number {
  let n = piece.nodeCount;
  for (const f of filled) n += f.nodeCount - 1;
  return n;
}

/**
 * Writes a piece and its holes (filled[i] for piece.holes[i], each whole) into `out` from node
 * `at`, numbered as buildSubtree numbers them, and adds `at` to every inner child index. buildSubtree
 * numbers a node's inner children when it takes the node off its stack, which is last in, first out,
 * so everything a hole's node numbers is one run, in the order the hole numbered it on its own.
 */
export function stitchSubtree(piece: SubtreePiece, filled: readonly SubtreePiece[], out: Uint32Array, at: number): void {
  const W = BVH_NODE_WORDS;
  const holeOf = new Map<number, number>();
  piece.holes.forEach((h, i) => { holeOf.set(h.id, i); });
  const numberOf = new Int32Array(piece.nodeCount).fill(-1);
  const holeBase = new Int32Array(piece.holes.length);
  const src = piece.nodes;
  let counter = 1;
  numberOf[0] = 0;
  const stack: number[] = [];
  const visit = (node: number) => {
    for (let side = 0; side < 2; side++) {
      const base = node * W + side * 8;
      if (src[base + 7] !== 0 || src[base + 3] === BVH_EMPTY_CHILD) continue;
      const child = src[base + 3];
      numberOf[child] = counter++;
      stack.push(child);
    }
  };
  visit(0);
  while (stack.length > 0) {
    const node = stack.pop()!;
    const hole = holeOf.get(node);
    if (hole === undefined) {
      visit(node);
    } else {
      holeBase[hole] = counter;
      counter += filled[hole].nodeCount - 1;
    }
  }
  const remap = (dst: number, map: (child: number) => number) => {
    for (const w of [3, 11]) {
      if (out[dst + w + 4] === 0 && out[dst + w] !== BVH_EMPTY_CHILD) out[dst + w] = map(out[dst + w]) + at;
    }
  };
  for (let node = 0; node < piece.nodeCount; node++) {
    if (holeOf.has(node)) continue;
    const dst = (at + numberOf[node]) * W;
    out.set(src.subarray(node * W, node * W + W), dst);
    remap(dst, (child) => numberOf[child]);
  }
  piece.holes.forEach((h, i) => {
    const f = filled[i];
    // Local node k > 0 goes to base + k - 1: one run, copied at once, its inner child indices moved by that much.
    const shift = at + holeBase[i] - 1;
    const rootDst = (at + numberOf[h.id]) * W;
    out.set(f.nodes.subarray(0, W), rootDst);
    if (f.nodeCount > 1) out.set(f.nodes.subarray(W, f.nodeCount * W), (shift + 1) * W);
    for (let dst = rootDst, node = 0; node < f.nodeCount; node++, dst = (shift + node) * W) {
      if (out[dst + 7] === 0 && out[dst + 3] !== BVH_EMPTY_CHILD) out[dst + 3] += shift;
      if (out[dst + 15] === 0 && out[dst + 11] !== BVH_EMPTY_CHILD) out[dst + 11] += shift;
    }
  });
}

export function reorderSlice(indices: Uint32Array, out: Uint32Array, order: Uint32Array, start: number, end: number): void {
  for (let i = start; i < end; i++) {
    const src = order[i] * 3;
    const dst = i * 3;
    out[dst + 0] = indices[src + 0];
    out[dst + 1] = indices[src + 1];
    out[dst + 2] = indices[src + 2];
  }
}

function emptyBvh(): BvhData {
  const emptyNodes = new Uint32Array(BVH_NODE_WORDS);
  const emptyF32 = new Float32Array(emptyNodes.buffer);
  writeChild(emptyNodes, emptyF32, 0, 0, INF, INF, INF, -INF, -INF, -INF, BVH_EMPTY_CHILD, 0);
  writeChild(emptyNodes, emptyF32, 0, 1, INF, INF, INF, -INF, -INF, -INF, BVH_EMPTY_CHILD, 0);
  return { nodes: emptyNodes, reorderedIndices: new Uint32Array(0), triOrder: new Uint32Array(0), nodeCount: 1, rootMin: [0, 0, 0], rootMax: [0, 0, 0] };
}

/** Synchronous SAH BVH2 build (any size, runs directly on caller thread). */
export function buildBvhSync(positions: Float32Array, indices: Uint32Array, options: BvhBuildOptions = {}): BvhData {
  const maxLeaf = options.maxLeaf ?? DEFAULT_MAX_LEAF;
  const ntris = indices.length / 3;
  if (ntris === 0) return emptyBvh();
  const sorted = new Float32Array(ntris * 6);
  const triOrder = new Uint32Array(ntris);
  fillTriBoundsRange(positions, indices, sorted, triOrder, 0, ntris);
  const { nodes, nodeCount, rootMin, rootMax } = buildSubtree(sorted, triOrder, 0, ntris, maxLeaf);
  const reorderedIndices = new Uint32Array(ntris * 3);
  reorderSlice(indices, reorderedIndices, triOrder, 0, ntris);
  return { nodes, reorderedIndices, triOrder, nodeCount, rootMin, rootMax };
}

/** CPU reference ray-BVH closest-hit test (used in unit tests to verify BVH correctness). */
export function intersectBvhCpu(
  bvh: BvhData,
  positions: Float32Array,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  tMax = 1e30,
): { readonly t: number; readonly tri: number } | null {
  if (bvh.reorderedIndices.length === 0) return null;
  const f32 = new Float32Array(bvh.nodes.buffer, bvh.nodes.byteOffset, bvh.nodes.length);
  const u32 = bvh.nodes;
  const invX = 1 / (Math.abs(dir[0]) > 1e-12 ? dir[0] : (dir[0] >= 0 ? 1e-12 : -1e-12));
  const invY = 1 / (Math.abs(dir[1]) > 1e-12 ? dir[1] : (dir[1] >= 0 ? 1e-12 : -1e-12));
  const invZ = 1 / (Math.abs(dir[2]) > 1e-12 ? dir[2] : (dir[2] >= 0 ? 1e-12 : -1e-12));

  const hitBox = (base: number, bestT: number): number => {
    const tx0 = (f32[base + 0] - origin[0]) * invX;
    const tx1 = (f32[base + 4] - origin[0]) * invX;
    const ty0 = (f32[base + 1] - origin[1]) * invY;
    const ty1 = (f32[base + 5] - origin[1]) * invY;
    const tz0 = (f32[base + 2] - origin[2]) * invZ;
    const tz1 = (f32[base + 6] - origin[2]) * invZ;
    const tmin = Math.max(Math.min(tx0, tx1), Math.min(ty0, ty1), Math.min(tz0, tz1), 0);
    const tmax = Math.min(Math.max(tx0, tx1), Math.max(ty0, ty1), Math.max(tz0, tz1), bestT);
    return tmin <= tmax ? tmin : INF;
  };

  let bestT = tMax;
  let bestTri = -1;
  const stack = new Int32Array(64);
  let sp = 1;
  stack[0] = 0;

  while (sp > 0) {
    const nodeIdx = stack[--sp];
    const base = nodeIdx * BVH_NODE_WORDS;

    const lCount = u32[base + 7];
    const lIdx = u32[base + 3];
    const lValid = lCount > 0 || lIdx !== BVH_EMPTY_CHILD;
    const lHit = lValid ? hitBox(base, bestT) : INF;
    if (lHit < INF && lCount > 0) {
      for (let i = lIdx; i < lIdx + lCount; i++) {
        const hit = intersectTri(positions, bvh.reorderedIndices, i, origin, dir, bestT);
        if (hit >= 0) { bestT = hit; bestTri = bvh.triOrder[i]; }
      }
    }

    const rCount = u32[base + 15];
    const rIdx = u32[base + 11];
    const rValid = rCount > 0 || rIdx !== BVH_EMPTY_CHILD;
    const rHit = rValid ? hitBox(base + 8, bestT) : INF;
    if (rHit < INF && rCount > 0) {
      for (let i = rIdx; i < rIdx + rCount; i++) {
        const hit = intersectTri(positions, bvh.reorderedIndices, i, origin, dir, bestT);
        if (hit >= 0) { bestT = hit; bestTri = bvh.triOrder[i]; }
      }
    }

    const pushL = lHit < INF && lCount === 0 && lIdx !== BVH_EMPTY_CHILD;
    const pushR = rHit < INF && rCount === 0 && rIdx !== BVH_EMPTY_CHILD;
    if (pushL && pushR) {
      if (lHit < rHit) { stack[sp++] = rIdx; stack[sp++] = lIdx; }
      else { stack[sp++] = lIdx; stack[sp++] = rIdx; }
    } else if (pushL) {
      stack[sp++] = lIdx;
    } else if (pushR) {
      stack[sp++] = rIdx;
    }
  }
  return bestTri >= 0 ? { t: bestT, tri: bestTri } : null;
}

function intersectTri(
  positions: Float32Array,
  indices: Uint32Array,
  triIdx: number,
  o: readonly [number, number, number],
  d: readonly [number, number, number],
  tMax: number,
): number {
  const i0 = indices[triIdx * 3 + 0] * 3;
  const i1 = indices[triIdx * 3 + 1] * 3;
  const i2 = indices[triIdx * 3 + 2] * 3;
  const v0x = positions[i0], v0y = positions[i0 + 1], v0z = positions[i0 + 2];
  const e1x = positions[i1] - v0x, e1y = positions[i1 + 1] - v0y, e1z = positions[i1 + 2] - v0z;
  const e2x = positions[i2] - v0x, e2y = positions[i2 + 1] - v0y, e2z = positions[i2 + 2] - v0z;
  const px = d[1] * e2z - d[2] * e2y;
  const py = d[2] * e2x - d[0] * e2z;
  const pz = d[0] * e2y - d[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return -1;
  const invDet = 1 / det;
  const tx = o[0] - v0x, ty = o[1] - v0y, tz = o[2] - v0z;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return -1;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) * invDet;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 0 && t < tMax ? t : -1;
}
