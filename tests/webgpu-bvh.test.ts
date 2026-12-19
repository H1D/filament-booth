import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { binPlan, buildBvhSync, buildSubtree, buildSubtreeFrom, chooseSplit, fillTriBoundsRange, intersectBvhCpu, mergeBins, mergeBounds, stitchedCount, stitchSubtree, type Bins, type BvhData, type SubtreePiece } from "../src/photo/webgpu-bvh";
import { buildBvhParallel, buildBvhSplitSync } from "../src/photo/webgpu-bvh-parallel";
import { createWasmBvhRunner, planWasmLayout, supportsBvhWasm, WASM_MAX_PAGES, workerRegion } from "../src/photo/webgpu-bvh-wasm";
import { referenceBvhParallel, referenceBvhSync } from "./support/bvh-reference";
import { primitiveGeometry } from "../src/scene";
import { beadMesh } from "../tools/parity/fixtures";

function bruteForceHit(
  positions: Float32Array,
  indices: Uint32Array,
  o: readonly [number, number, number],
  d: readonly [number, number, number],
): { readonly t: number; readonly tri: number } | null {
  let bestT = 1e30;
  let bestTri = -1;
  const ntris = indices.length / 3;
  for (let tri = 0; tri < ntris; tri++) {
    const i0 = indices[tri * 3 + 0] * 3;
    const i1 = indices[tri * 3 + 1] * 3;
    const i2 = indices[tri * 3 + 2] * 3;
    const v0x = positions[i0], v0y = positions[i0 + 1], v0z = positions[i0 + 2];
    const e1x = positions[i1] - v0x, e1y = positions[i1 + 1] - v0y, e1z = positions[i1 + 2] - v0z;
    const e2x = positions[i2] - v0x, e2y = positions[i2 + 1] - v0y, e2z = positions[i2 + 2] - v0z;
    const px = d[1] * e2z - d[2] * e2y;
    const py = d[2] * e2x - d[0] * e2z;
    const pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const invDet = 1 / det;
    const tx = o[0] - v0x, ty = o[1] - v0y, tz = o[2] - v0z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * invDet;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t > 0 && t < bestT) { bestT = t; bestTri = tri; }
  }
  return bestTri >= 0 ? { t: bestT, tri: bestTri } : null;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function verifyRays(positions: Float32Array, indices: Uint32Array, radius: number, center: readonly [number, number, number], count = 500) {
  const bvh = buildBvhSync(positions, indices);
  const rand = lcg(42 + indices.length);
  let hits = 0;
  for (let i = 0; i < count; i++) {
    const theta = 2 * Math.PI * rand();
    const z = 2 * rand() - 1;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const dx = r * Math.cos(theta), dy = r * Math.sin(theta), dz = z;
    // Shoot either from outside toward center-perturbed target, or from inside outward.
    const fromOutside = i % 2 === 0;
    const ox = fromOutside ? center[0] - dx * radius * 2.5 + (rand() - 0.5) * radius * 0.6 : center[0] + (rand() - 0.5) * radius * 0.4;
    const oy = fromOutside ? center[1] - dy * radius * 2.5 + (rand() - 0.5) * radius * 0.6 : center[1] + (rand() - 0.5) * radius * 0.4;
    const oz = fromOutside ? center[2] - dz * radius * 2.5 + (rand() - 0.5) * radius * 0.6 : center[2] + (rand() - 0.5) * radius * 0.4;
    const got = intersectBvhCpu(bvh, positions, [ox, oy, oz], [dx, dy, dz]);
    const ref = bruteForceHit(positions, indices, [ox, oy, oz], [dx, dy, dz]);
    if (ref === null) {
      expect(got).toBeNull();
    } else {
      expect(got).not.toBeNull();
      expect(got!.t).toBeCloseTo(ref.t, 6);
      hits++;
    }
  }
  expect(hits).toBeGreaterThan(20);
}

describe("webgpu-bvh", () => {
  test("matches brute-force ray intersection on cube and sphere primitives", () => {
    const cube = primitiveGeometry("cube", 1);
    verifyRays(cube.positions, cube.index, 0.9, [0, 0, 0]);
    const sphere = primitiveGeometry("sphere", 16);
    verifyRays(sphere.positions, sphere.index, 0.6, [0, 0, 0]);
  });

  test("matches brute-force ray intersection on a swept bead mesh", () => {
    const mesh = beadMesh({
      layers: 6, perimeters: 2, segments: 48, ringVerts: 8,
      halfSizeM: [0.012, 0.008], layerHeightM: 0.0002, beadWidthM: 0.00045,
    });
    verifyRays(mesh.position, mesh.index, 0.016, [0, 0, 0.0006], 500);
  });

  test("handles empty, single-triangle and degenerate coincident meshes", () => {
    const empty = buildBvhSync(new Float32Array(0), new Uint32Array(0));
    expect(empty.nodeCount).toBe(1);
    expect(intersectBvhCpu(empty, new Float32Array(0), [0, 0, 1], [0, 0, -1])).toBeNull();

    const singlePos = Float32Array.of(-1, -1, 0, 1, -1, 0, 0, 1, 0);
    const singleIdx = Uint32Array.of(0, 1, 2);
    const single = buildBvhSync(singlePos, singleIdx);
    const hit = intersectBvhCpu(single, singlePos, [0, 0, 2], [0, 0, -1]);
    expect(hit).toEqual({ t: 2, tri: 0 });
    expect(intersectBvhCpu(single, singlePos, [5, 0, 2], [0, 0, -1])).toBeNull();

    // Coincident triangles force median split without exceeding depth or capacity.
    const dupPos = new Float32Array(12 * 9);
    const dupIdx = new Uint32Array(12 * 3);
    for (let t = 0; t < 12; t++) {
      dupPos.set([-1, -1, 0, 1, -1, 0, 0, 1, 0], t * 9);
      dupIdx.set([t * 3, t * 3 + 1, t * 3 + 2], t * 3);
    }
    const dup = buildBvhSync(dupPos, dupIdx);
    const dupHit = intersectBvhCpu(dup, dupPos, [0, 0, 3], [0, 0, -1]);
    expect(dupHit?.t).toBeCloseTo(3, 6);
  });
});

/** A triangle soup with clusters, slivers, coincident centroids, signed zeros and long thin runs. */
function awkwardSoup(ntris: number, seed: number): { positions: Float32Array; indices: Uint32Array } {
  const rand = lcg(seed);
  const positions = new Float32Array(ntris * 9);
  const indices = new Uint32Array(ntris * 3);
  for (let t = 0; t < ntris; t++) {
    const kind = t % 7;
    const cx = kind === 0 ? 0 : kind === 1 ? -0 : (rand() - 0.5) * (kind === 2 ? 0.001 : 2);
    const cy = kind === 3 ? 0.25 : (rand() - 0.5) * 2;
    const cz = kind === 4 ? t * 1e-4 : (rand() - 0.5) * 2;
    const s = kind === 5 ? 1e-6 : 0.01 + rand() * 0.05;
    for (let v = 0; v < 3; v++) {
      const o = t * 9 + v * 3;
      positions[o] = kind === 1 && v === 0 ? -0 : cx + (rand() - 0.5) * s;
      positions[o + 1] = cy + (rand() - 0.5) * s;
      positions[o + 2] = cz + (rand() - 0.5) * s;
      indices[t * 3 + v] = t * 3 + v;
    }
  }
  return { positions, indices };
}

function expectSameBvh(got: BvhData, want: BvhData): void {
  expect(got.nodeCount).toBe(want.nodeCount);
  expect(Buffer.from(got.nodes.buffer, got.nodes.byteOffset, got.nodes.byteLength).equals(Buffer.from(want.nodes.buffer, want.nodes.byteOffset, want.nodes.byteLength))).toBe(true);
  expect(got.triOrder).toEqual(want.triOrder);
  expect(got.reorderedIndices).toEqual(want.reorderedIndices);
  expect(got.rootMin).toEqual(want.rootMin);
  expect(got.rootMax).toEqual(want.rootMax);
}

// The builder was rewritten for speed. The tree a photo is traced through must not change by a bit,
// so these compare it with the builder as it was (tests/support/bvh-reference.ts).
describe("webgpu-bvh builds the reference builder's bytes", () => {
  const bead = beadMesh({
    layers: 10, perimeters: 3, segments: 64, ringVerts: 8,
    halfSizeM: [0.012, 0.008], layerHeightM: 0.0002, beadWidthM: 0.00045,
  });
  const meshes = [
    ["cube", primitiveGeometry("cube", 1).positions, primitiveGeometry("cube", 1).index],
    ["sphere", primitiveGeometry("sphere", 24).positions, primitiveGeometry("sphere", 24).index],
    ["bead", bead.position, bead.index],
    ["soup", awkwardSoup(20_000, 3).positions, awkwardSoup(20_000, 3).indices],
  ] as const;

  test.each(meshes)("on one thread: %s", (_name, positions, indices) => {
    for (const maxLeaf of [4, 8]) expectSameBvh(buildBvhSync(positions, indices, { maxLeaf }), referenceBvhSync(positions, indices, { maxLeaf }));
  });

  test.each(meshes)("split into top levels and subtrees, whole or in chunks: %s", async (_name, positions, indices) => {
    for (const workers of [2, 7]) {
      const want = referenceBvhParallel(positions, indices, workers);
      for (const chunks of [1, 5, workers]) expectSameBvh(await buildBvhSplitSync(positions, indices, workers, 4, chunks), want);
    }
  });

  test.each(meshes)("subtrees started as soon as their jobs are final, built in pieces: %s", async (_name, positions, indices) => {
    for (const workers of [2, 7]) {
      const want = referenceBvhParallel(positions, indices, workers);
      for (const holeBelow of [64, 1000]) expectSameBvh(await buildBvhSplitSync(positions, indices, workers, 4, 3, holeBelow), want);
    }
  });

  test("many meshes and worker counts: no job the top levels go on to split is started early", async () => {
    for (let seed = 20; seed < 32; seed++) {
      const { positions, indices } = awkwardSoup(3_000 + seed * 517, seed);
      for (const workers of [2, 3, 5, 8]) {
        expectSameBvh(await buildBvhSplitSync(positions, indices, workers, 4, 2, 200), referenceBvhParallel(positions, indices, workers));
      }
    }
  }, 60_000);

  test("a mesh big enough for the shared top-level passes", async () => {
    const { positions, indices } = awkwardSoup(300_000, 11);
    const want = referenceBvhParallel(positions, indices, 7);
    expectSameBvh(await buildBvhSplitSync(positions, indices, 7, 4, 7), want);
    expectSameBvh(await buildBvhSplitSync(positions, indices, 7, 4, 7, 2_000), want);
  }, 60_000);
});

describe("a subtree built in pieces", () => {
  const { positions, indices } = awkwardSoup(60_000, 5);
  const ntris = indices.length / 3;
  const fresh = () => {
    const sorted = new Float32Array(ntris * 6);
    const order = new Uint32Array(ntris);
    fillTriBoundsRange(positions, indices, sorted, order, 0, ntris);
    return { sorted, order };
  };

  test.each([[50_000], [9_000], [700], [40], [12]])("holes below %i slots stitch back to buildSubtree's bytes", (holeBelow) => {
    for (const maxLeaf of [4, 8]) {
      const want = fresh();
      const whole = buildSubtree(want.sorted, want.order, 0, ntris, maxLeaf);
      const got = fresh();
      const piece = buildSubtreeFrom(got.sorted, got.order, 0, ntris, maxLeaf, 1, holeBelow);
      expect(piece.holes.length).toBeGreaterThan(0);
      // Filled last first, to show the order they are built in does not matter.
      const filled = piece.holes.map(() => null as unknown as ReturnType<typeof buildSubtreeFrom>);
      for (let i = piece.holes.length - 1; i >= 0; i--) {
        const h = piece.holes[i];
        filled[i] = buildSubtreeFrom(got.sorted, got.order, h.start, h.end, maxLeaf, h.depth, 0);
      }
      const count = stitchedCount(piece, filled);
      expect(count).toBe(whole.nodeCount);
      const out = new Uint32Array((count + 3) * 16);
      stitchSubtree(piece, filled, out, 3);
      // Placed 3 nodes in, every inner child index moves by 3.
      const shifted = whole.nodes.slice();
      for (let n = 0; n < whole.nodeCount; n++) {
        for (const w of [3, 11]) if (shifted[n * 16 + w + 4] === 0 && shifted[n * 16 + w] !== 0xffffffff) shifted[n * 16 + w] += 3;
      }
      expect(Buffer.from(out.buffer, 3 * 64, count * 64).equals(Buffer.from(shifted.buffer, 0, count * 64))).toBe(true);
      expect(got.order).toEqual(want.order);
      expect(got.sorted).toEqual(want.sorted);
    }
  });
});

describe("the parallel build's workers", () => {
  test("workers that cannot load their script fail the build instead of leaving it waiting", async () => {
    const { positions, indices } = awkwardSoup(70_000, 9);
    // Each stand-in reports a load error before it is given any task, and never answers, as a worker whose script is gone does.
    vi.stubGlobal("Worker", class {
      onerror: ((e: { message: string }) => void) | null = null;
      onmessage: unknown = null;
      constructor() { queueMicrotask(() => { this.onerror?.({ message: "script failed to load" }); }); }
      postMessage(): void {}
      terminate(): void {}
    });
    vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
    try {
      await expect(buildBvhParallel(positions, indices)).rejects.toThrow("script failed to load");
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);

  test("a load error with no message (a plain error event, as browsers send) still names the cause", async () => {
    const { positions, indices } = awkwardSoup(70_000, 9);
    vi.stubGlobal("Worker", class {
      onerror: ((e: Event) => void) | null = null;
      onmessage: unknown = null;
      constructor() { queueMicrotask(() => { this.onerror?.(new Event("error")); }); }
      postMessage(): void {}
      terminate(): void {}
    });
    vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
    try {
      await expect(buildBvhParallel(positions, indices)).rejects.toThrow("BVH worker: error, it may not have loaded");
    } finally {
      vi.unstubAllGlobals();
    }
  }, 20_000);
});

describe("webgpu-bvh WASM SIMD128 kernel", () => {
  const wasmPath = resolve(import.meta.dirname, "../public/bvh/bvh-simd.wasm");
  const wasmModule = new WebAssembly.Module(readFileSync(wasmPath));

  test("supportsBvhWasm detects SIMD128 and planWasmLayout enforces the 2 GiB ceiling", () => {
    expect(supportsBvhWasm()).toBe(true);
    const ok = planWasmLayout(100_000 * 12, 200_000 * 12, 200_000, 8, 16_384);
    expect(ok).not.toBeNull();
    expect(ok!.pages).toBeLessThanOrEqual(WASM_MAX_PAGES);
    // 50M triangles clearly exceeds 2 GiB linear memory -> clean null fallback.
    expect(planWasmLayout(50_000_000 * 12, 50_000_000 * 12, 50_000_000, 15, 500_000)).toBeNull();
  });

  const bead = beadMesh({
    layers: 10, perimeters: 3, segments: 64, ringVerts: 8,
    halfSizeM: [0.012, 0.008], layerHeightM: 0.0002, beadWidthM: 0.00045,
  });
  const meshes = [
    ["cube", primitiveGeometry("cube", 1).positions, primitiveGeometry("cube", 1).index],
    ["sphere", primitiveGeometry("sphere", 24).positions, primitiveGeometry("sphere", 24).index],
    ["bead", bead.position, bead.index],
    ["soup", awkwardSoup(20_000, 3).positions, awkwardSoup(20_000, 3).indices],
  ] as const;

  test.each(meshes)("matches referenceBvhSync byte for byte via WASM runner: %s", (_name, positions, indices) => {
    const ntris = indices.length / 3;
    const layout = planWasmLayout(positions.byteLength, indices.byteLength, ntris, 2, Math.max(ntris + 16, 16_384))!;
    const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
    new Float32Array(memory.buffer, layout.posOff, positions.length).set(positions);
    new Uint32Array(memory.buffer, layout.idxOff, indices.length).set(indices);

    // Two distinct worker instances sharing one WebAssembly.Memory, with distinct stacks.
    const r0 = workerRegion(layout, 0);
    const r1 = workerRegion(layout, 1);
    const mk = (r: ReturnType<typeof workerRegion>) => createWasmBvhRunner({
      type: "wasm-init", module: wasmModule, memory,
      stackTop: r.stackTop, scratchOff: r.scratchOff, holesOff: r.holesOff, holesCap: layout.holesCap,
      nodesOff: r.nodesOff, nodesCap: layout.nodesCap,
      posOff: layout.posOff, idxOff: layout.idxOff, sortedOff: layout.sortedOff, orderOff: layout.orderOff, outOff: layout.outOff, ntris,
    });
    const run0 = mk(r0);
    const run1 = mk(r1);

    const midFill = ntris >>> 1;
    run0({ type: "wasm-fill", start: 0, end: midFill });
    run1({ type: "wasm-fill", start: midFill, end: ntris });

    const b0 = run0({ type: "wasm-bounds", start: 0, end: midFill }).result as number[];
    const b1 = run1({ type: "wasm-bounds", start: midFill, end: ntris }).result as number[];
    mergeBounds(b0, b1);

    // Exercise centroid + bins + partition/split kernels too, then build whole tree with holes on worker 0 and fill holes on worker 1.
    const c0 = run0({ type: "wasm-centroid", start: 0, end: midFill }).result as number[];
    const c1 = run1({ type: "wasm-centroid", start: midFill, end: ntris }).result as number[];
    mergeBounds(c0, c1);
    const plan = binPlan(c0);
    const bins0 = run0({ type: "wasm-bins", start: 0, end: midFill, plan }).result as Bins;
    const bins1 = run1({ type: "wasm-bins", start: midFill, end: ntris, plan }).result as Bins;
    mergeBins(bins0, bins1);
    expect(chooseSplit(c0, bins0)).toBeDefined();

    const holeBelow = ntris > 500 ? 300 : 0;
    const piece = run0({ type: "wasm-piece", start: 0, end: ntris, maxLeaf: 4, depth: 1, holeBelow }).result as SubtreePiece;
    const filled = piece.holes.map((h) =>
      run1({ type: "wasm-piece", start: h.start, end: h.end, maxLeaf: 4, depth: h.depth, holeBelow: 0 }).result as SubtreePiece,
    );
    const nodeCount = stitchedCount(piece, filled);
    const nodes = new Uint32Array(nodeCount * 16);
    stitchSubtree(piece, filled, nodes, 0);

    const got: BvhData = {
      nodes,
      nodeCount,
      rootMin: [b0[0], b0[1], b0[2]],
      rootMax: [b0[3], b0[4], b0[5]],
      triOrder: new Uint32Array(memory.buffer, layout.orderOff, ntris).slice(),
      reorderedIndices: new Uint32Array(memory.buffer, layout.outOff, indices.length).slice(),
    };
    const want = referenceBvhSync(positions, indices, { maxLeaf: 4 });
    expectSameBvh(got, want);
  });

  test("wasm-partition and wasm-split match JS on awkwardSoup with signed zeros", () => {
    const { positions, indices } = awkwardSoup(12_000, 17);
    const ntris = indices.length / 3;
    const layout = planWasmLayout(positions.byteLength, indices.byteLength, ntris, 1, 16_384)!;
    const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
    new Float32Array(memory.buffer, layout.posOff, positions.length).set(positions);
    new Uint32Array(memory.buffer, layout.idxOff, indices.length).set(indices);
    const r0 = workerRegion(layout, 0);
    const run = createWasmBvhRunner({
      type: "wasm-init", module: wasmModule, memory,
      stackTop: r0.stackTop, scratchOff: r0.scratchOff, holesOff: r0.holesOff, holesCap: layout.holesCap,
      nodesOff: r0.nodesOff, nodesCap: layout.nodesCap,
      posOff: layout.posOff, idxOff: layout.idxOff, sortedOff: layout.sortedOff, orderOff: layout.orderOff, outOff: layout.outOff, ntris,
    });
    run({ type: "wasm-fill", start: 0, end: ntris });
    const split = run({ type: "wasm-split", start: 0, end: ntris }).result as { mid: number; bounds: number[] };
    expect(split.mid).toBeGreaterThan(0);
    expect(split.mid).toBeLessThan(ntris);
    // Partition left child explicitly via wasm-centroid -> wasm-bins -> wasm-partition
    const c = run({ type: "wasm-centroid", start: 0, end: split.mid }).result as number[];
    const bins = run({ type: "wasm-bins", start: 0, end: split.mid, plan: binPlan(c) }).result as Bins;
    const { axis, split: plane } = chooseSplit(c, bins);
    expect(axis).toBeGreaterThanOrEqual(0);
    const parted = run({ type: "wasm-partition", start: 0, end: split.mid, axis, split: plane }).result as { mid: number; bounds: number[] };
    expect(parted.mid).toBeGreaterThan(0);
    expect(parted.mid).toBeLessThan(split.mid);
    run({ type: "wasm-reorder", start: 0, end: ntris });
    const out = new Uint32Array(memory.buffer, layout.outOff, indices.length);
    const ord = new Uint32Array(memory.buffer, layout.orderOff, ntris);
    for (let i = 0; i < 64; i++) {
      expect(out[i * 3]).toBe(indices[ord[i] * 3]);
    }
  });

  test("nodesCap and holesCap overflow resume in JS with byte-identical output", () => {
    const cases: { name: string; positions: Float32Array; indices: Uint32Array; holeBelow: number; nodesCap: number; holesCap: number }[] = [];
    const soup = awkwardSoup(2_000, 3);
    for (const nodesCap of [0, 1, 2, 5, 50]) cases.push({ name: `soup nodesCap=${nodesCap}`, ...soup, holeBelow: 0, nodesCap, holesCap: 64 });
    for (const holesCap of [0, 1, 2, 5]) cases.push({ name: `soup holesCap=${holesCap}`, ...soup, holeBelow: 64, nodesCap: 4096, holesCap });
    // Signed-zero degenerate mesh that diverged when fallback ran over mutated arrays.
    const szPos = new Float32Array(20 * 9);
    const szIdx = new Uint32Array(20 * 3);
    for (let t = 0; t < 20; t++) {
      const x = t < 10 ? 0 : -0;
      const z = t % 2;
      for (let v = 0; v < 3; v++) {
        szPos.set([x, 0, z], t * 9 + v * 3);
        szIdx[t * 3 + v] = t * 3 + v;
      }
    }
    for (const nodesCap of [0, 1, 2, 3, 5]) cases.push({ name: `signedZero nodesCap=${nodesCap}`, positions: szPos, indices: szIdx, holeBelow: 0, nodesCap, holesCap: 16 });

    for (const tc of cases) {
      const ntris = tc.indices.length / 3;
      const layout = planWasmLayout(tc.positions.byteLength, tc.indices.byteLength, ntris, 1, Math.max(ntris + 16, 1024))!;
      const memory = new WebAssembly.Memory({ initial: layout.pages, maximum: layout.pages, shared: true });
      new Float32Array(memory.buffer, layout.posOff, tc.positions.length).set(tc.positions);
      new Uint32Array(memory.buffer, layout.idxOff, tc.indices.length).set(tc.indices);
      const r0 = workerRegion(layout, 0);
      const run = createWasmBvhRunner({
        type: "wasm-init", module: wasmModule, memory,
        stackTop: r0.stackTop, scratchOff: r0.scratchOff, holesOff: r0.holesOff, holesCap: tc.holesCap,
        nodesOff: r0.nodesOff, nodesCap: tc.nodesCap,
        posOff: layout.posOff, idxOff: layout.idxOff, sortedOff: layout.sortedOff, orderOff: layout.orderOff, outOff: layout.outOff, ntris,
      });
      run({ type: "wasm-fill", start: 0, end: ntris });
      const b = run({ type: "wasm-bounds", start: 0, end: ntris }).result as number[];
      const piece = run({ type: "wasm-piece", start: 0, end: ntris, maxLeaf: 4, depth: 1, holeBelow: tc.holeBelow }).result as SubtreePiece;
      const filled = piece.holes.map((h) =>
        run({ type: "wasm-piece", start: h.start, end: h.end, maxLeaf: 4, depth: h.depth, holeBelow: 0 }).result as SubtreePiece,
      );
      const nodeCount = stitchedCount(piece, filled);
      const nodes = new Uint32Array(nodeCount * 16);
      stitchSubtree(piece, filled, nodes, 0);
      expectSameBvh(
        {
          nodes, nodeCount,
          rootMin: [b[0], b[1], b[2]], rootMax: [b[3], b[4], b[5]],
          triOrder: new Uint32Array(memory.buffer, layout.orderOff, ntris).slice(),
          reorderedIndices: new Uint32Array(memory.buffer, layout.outOff, tc.indices.length).slice(),
        },
        referenceBvhSync(tc.positions, tc.indices, { maxLeaf: 4 }),
      );
    }
  });

  test("edge cases: NaN vertices, signed-zero Z centroids, >=1e30 bounds, and empty/inverted ranges", () => {
    // 1. Mixed NaN vertex on right side of partition must not poison right-child AABBs.
    const nanPos = new Float32Array(100 * 9);
    const nanIdx = new Uint32Array(100 * 3);
    for (let t = 0; t < 100; t++) {
      for (let v = 0; v < 3; v++) {
        const o = t * 9 + v * 3;
        if (t % 2 === 0 && v === 2) nanPos.set([NaN, NaN, NaN], o);
        else nanPos.set([t * 0.1 + v * 0.01, t * 0.1 + v * 0.01 + 1, t * 0.1 + v * 0.01 + 2], o);
        nanIdx[t * 3 + v] = t * 3 + v;
      }
    }
    const nanLayout = planWasmLayout(nanPos.byteLength, nanIdx.byteLength, 100, 1, 1024)!;
    const nanMem = new WebAssembly.Memory({ initial: nanLayout.pages, maximum: nanLayout.pages, shared: true });
    new Float32Array(nanMem.buffer, nanLayout.posOff, nanPos.length).set(nanPos);
    new Uint32Array(nanMem.buffer, nanLayout.idxOff, nanIdx.length).set(nanIdx);
    const nr0 = workerRegion(nanLayout, 0);
    const nanRun = createWasmBvhRunner({
      type: "wasm-init", module: wasmModule, memory: nanMem,
      stackTop: nr0.stackTop, scratchOff: nr0.scratchOff, holesOff: nr0.holesOff, holesCap: nanLayout.holesCap,
      nodesOff: nr0.nodesOff, nodesCap: nanLayout.nodesCap,
      posOff: nanLayout.posOff, idxOff: nanLayout.idxOff, sortedOff: nanLayout.sortedOff, orderOff: nanLayout.orderOff, outOff: nanLayout.outOff, ntris: 100,
    });
    nanRun({ type: "wasm-fill", start: 0, end: 100 });
    const nanB = nanRun({ type: "wasm-bounds", start: 0, end: 100 }).result as number[];
    const nanP = nanRun({ type: "wasm-piece", start: 0, end: 100, maxLeaf: 4, depth: 1, holeBelow: 0 }).result as SubtreePiece;
    expectSameBvh(
      {
        nodes: nanP.nodes, nodeCount: nanP.nodeCount,
        rootMin: [nanB[0], nanB[1], nanB[2]], rootMax: [nanB[3], nanB[4], nanB[5]],
        triOrder: new Uint32Array(nanMem.buffer, nanLayout.orderOff, 100).slice(),
        reorderedIndices: new Uint32Array(nanMem.buffer, nanLayout.outOff, nanIdx.length).slice(),
      },
      referenceBvhSync(nanPos, nanIdx, { maxLeaf: 4 }),
    );

    // 2. Z-lane signed-zero tie-breaking in wasm-centroid ([+1, -0, +0, +1] and [-1, +0, -0, -1]).
    const zSorted = new Float32Array(nanMem.buffer, nanLayout.sortedOff, 24);
    const zVals = [1, -0, 0, 1];
    for (let i = 0; i < 4; i++) zSorted.set([0, 0, zVals[i], 0, 0, zVals[i]], i * 6);
    const cMinZ = (nanRun({ type: "wasm-centroid", start: 0, end: 4 }).result as number[])[2];
    expect(Object.is(cMinZ, -0)).toBe(true);
    const zVals2 = [-1, 0, -0, -1];
    for (let i = 0; i < 4; i++) zSorted.set([0, 0, zVals2[i], 0, 0, zVals2[i]], i * 6);
    const cMaxZ = (nanRun({ type: "wasm-centroid", start: 0, end: 4 }).result as number[])[5];
    expect(Object.is(cMaxZ, 0)).toBe(true);

    // 3. >= 1e30 coordinate in wasm-partition clamps INF32 back to exact f64 1e30.
    zSorted.set([1e31, 0, 0, 1e31, 0, 0], 0);
    const bigPart = nanRun({ type: "wasm-partition", start: 0, end: 1, axis: 0, split: 1e32 }).result as { mid: number; bounds: number[] };
    expect(bigPart.mid).toBe(1);
    expect(bigPart.bounds[0]).toBe(1e30);

    // 4. Empty and inverted ranges (start >= end, end == 0) never trap or corrupt.
    const emptyPart = nanRun({ type: "wasm-partition", start: 0, end: 0, axis: 0, split: 0 }).result as { mid: number; bounds: number[] };
    expect(emptyPart.mid).toBe(0);
    expect(emptyPart.bounds[0]).toBe(1e30);
    const invPart = nanRun({ type: "wasm-partition", start: 3, end: 2, axis: 0, split: 0 }).result as { mid: number; bounds: number[] };
    expect(invPart.mid).toBe(3);
    const invPiece = nanRun({ type: "wasm-piece", start: 3, end: 2, maxLeaf: 4, depth: 1, holeBelow: 0 }).result as SubtreePiece;
    expect(invPiece.nodeCount).toBe(1);
    expect(invPiece.holes).toHaveLength(0);
  });
});
