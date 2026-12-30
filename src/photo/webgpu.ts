/**
 * webgpu.ts: WebGPU compute path-tracing photo engine implementing Cycles 5.2.3
 * materials, lighting, camera/DoF, floor card ring, HDR world and OIDN guides.
 *
 * Expensive GPU allocations (Part BLAS, Part vertex attributes, Studio BLAS, HDR
 * importance tables) are cached separately and released after IDLE_MS or when the
 * tab hides, so editing lights, camera, film, world or turntable reuses the part
 * BVH in ~0 ms.
 */
import { frameFloats } from "../film";
import { BEAD_WORD, hiddenFacesSettled, unpackBeadWord } from "../print";
import { ROUGH_MIN, type BackdropSection, type BeadMaterial, type PartSection, type PropItem, type Scene } from "../scene";
import { decodeRgbe, partNormals, partRoughness, pathTangents, plateMask, visiblePart, visiblePartInSlices, visibleTriangles, type WorldImage } from "./cycles-upload";
import type { PhotoEngine } from "./photo";
import { BVH_NODE_WORDS, buildBvhSync } from "./webgpu-bvh";
import { buildBvhParallel } from "./webgpu-bvh-parallel";
import { warmBvhWasm } from "./webgpu-bvh-wasm";
import { PATH_TRACE_WGSL, RESOLVE_WGSL } from "./webgpu-shader";
import { measureStage } from "../timing";
import { SetupTimeout } from "./setup";
import { GpuKeeper } from "./webgpu-runtime";
import { SceneCache, untilCancelled, type WorldData } from "./webgpu-scene-cache";
import { buildBlackmanHarrisCdf, buildHdrCdf, GGX_TABLE_FLOATS, packGgxTables, type HdrImportanceData } from "./webgpu-tables";

const BASE = import.meta.env.BASE_URL;
export const IDLE_MS = 120_000;
/**
 * The squares one dispatch may trace. Sampling starts at TILE_START, the baseline's tile, and then takes the largest
 * size whose dispatch the last sample's pace says stays within DISPATCH_BUDGET_MS, so a fast GPU
 * traces a 1600 px photo in one dispatch per sample and a slow one stays far from the driver's
 * watchdog (2 s on Windows). Tiles change which pixels a dispatch covers, never a pixel's value.
 */
const TILE_SIZES = [512, 1024, 2048] as const;
const TILE_START = 512;
const DISPATCH_BUDGET_MS = 400;
/** After a failed device or pipeline, head starts leave WebGPU alone this long (a photo still tries). */
const RETRY_RUNTIME_MS = 60_000;
const PASS_INTERVAL_MS = 450;
/** Samples queued on the GPU ahead of the page. Two keep it busy while the page reads back a pass. */
const SAMPLES_IN_FLIGHT = 2;

const USAGE = { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 } as const;
const MAP_MODE_READ = 0x1;

export interface WebGpuRenderStats {
  readonly bvhMs: number;
  readonly uploadMs: number;
  readonly samplingMs: number;
  readonly readbackMs: number;
  readonly totalMs: number;
  readonly triangles: number;
  readonly nodes: number;
  readonly vramBytes: number;
  readonly bvhCached: boolean;
}

export interface WebGpuEngineOptions {
  readonly onStats?: (stats: WebGpuRenderStats) => void;
}

interface GpuRuntime {
  readonly device: GPUDevice;
  readonly tracePipeline: GPUComputePipeline;
  readonly resolvePipeline: GPUComputePipeline;
  readonly ggxData: Float32Array;
  readonly maxBindingBytes: number;
  readonly maxBufferBytes: number;
}

const alignUp = (n: number, a: number) => Math.ceil(n / a) * a;

/** Float32 to IEEE 754 binary16 bits (round-to-nearest-even). */
const halfScratchF32 = new Float32Array(1);
const halfScratchU32 = new Uint32Array(halfScratchF32.buffer);
function floatToHalf(value: number): number {
  halfScratchF32[0] = value;
  const u32 = halfScratchU32[0];
  const sign = (u32 >>> 16) & 0x8000;
  const exp = (u32 >>> 23) & 0xff;
  const mant = u32 & 0x7fffff;
  if (exp === 0xff) return sign | (mant ? 0x7e00 : 0x7c00);
  const newExp = exp - 127 + 15;
  if (newExp >= 31) return sign | 0x7c00;
  if (newExp <= 0) {
    if (newExp < -10) return sign;
    const m = mant | 0x800000;
    const shift = 14 - newExp;
    return sign | (m >>> shift);
  }
  return sign | (newExp << 10) | ((mant + 0x1000) >>> 13);
}

function quantizeSnorm16(v: number): number {
  const c = v < -1 ? -1 : v > 1 ? 1 : v;
  return Math.round(c * 32767) & 0xffff;
}

export const MAX_PALETTE_SLOTS = BEAD_WORD.slot.size;
export const PALETTE_SLOT_FLOATS = 12;
const PALETTE_FLOAT_OFFSET = 96;
const PARAMS_VEC4S = (PALETTE_FLOAT_OFFSET + MAX_PALETTE_SLOTS * PALETTE_SLOT_FLOATS) / 4;

/** Packs vertices [0, mesh's count) of `mesh` into `out`, 4 words each. Every vertex stands alone. */
export function packPartVertsInto(mesh: PartSection["mesh"], material: BeadMaterial, out: Uint32Array): void {
  const nverts = mesh.position.length / 3;
  const normals = partNormals(mesh, material);
  const tangents = pathTangents(mesh);
  const rough = partRoughness(mesh, material);
  const plate = plateMask(mesh);
  for (let i = 0; i < nverts; i++) {
    const nx = quantizeSnorm16(normals[i * 3 + 0]);
    const ny = quantizeSnorm16(normals[i * 3 + 1]);
    const nz = quantizeSnorm16(normals[i * 3 + 2]);
    const slot = unpackBeadWord(mesh.word[i], BEAD_WORD.slot);
    const flags = Number(plate[i] > 0.5) | (slot << 1);
    const tx = quantizeSnorm16(tangents[i * 3 + 0]);
    const ty = quantizeSnorm16(tangents[i * 3 + 1]);
    const tz = quantizeSnorm16(tangents[i * 3 + 2]);
    const rh = floatToHalf(rough[i]);
    const o = i * 4;
    out[o + 0] = nx | (ny << 16);
    out[o + 1] = nz | (flags << 16);
    out[o + 2] = tx | (ty << 16);
    out[o + 3] = tz | (rh << 16);
  }
}

/** Writes per-slot part material uniforms into `out` starting at `offset` floats; returns slot count. */
export function writePartPalette(material: BeadMaterial | undefined, out: Float32Array, offset = 0): number {
  if (!material) {
    out[offset + 0] = 0.5; out[offset + 1] = 0.5; out[offset + 2] = 0.5; out[offset + 3] = 1.5;
    out[offset + 4] = 0; out[offset + 5] = 0; out[offset + 6] = 0; out[offset + 7] = 0;
    out[offset + 8] = 0.5; out[offset + 9] = 0; out[offset + 10] = 0; out[offset + 11] = 0;
    return 0;
  }
  const slots = material.palette ?? [material];
  const count = Math.min(slots.length, MAX_PALETTE_SLOTS);
  for (let i = 0; i < count; i++) {
    const s = slots[i];
    const o = offset + i * PALETTE_SLOT_FLOATS;
    out[o + 0] = s.baseColor[0]; out[o + 1] = s.baseColor[1]; out[o + 2] = s.baseColor[2]; out[o + 3] = s.ior;
    out[o + 4] = s.anisotropy; out[o + 5] = s.mottleScale; out[o + 6] = s.mottleAmp; out[o + 7] = s.subsurface;
    out[o + 8] = s.plate.rough; out[o + 9] = s.plate.textured ? 1 : 0;
    out[o + 10] = s.plate.grainPerM; out[o + 11] = s.plate.bumpDistanceM;
  }
  return count;
}

const PACK_SLICE_VERTS = 262_144;

/** A task of its own for the page: input and frames go first. */
const yieldToPage = (): Promise<void> => {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  // A message is a task of its own without setTimeout's 4 ms clamp.
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
    channel.port2.postMessage(null);
  });
};

/**
 * Between slices of work done ahead of a photo, the page gets a turn once TURN_EVERY_MS have
 * passed since its last one; sooner, the work goes on. Each turn on a busy page can wait a frame,
 * so a turn per slice made the slicing itself the slow part.
 */
const TURN_EVERY_MS = 24;
let lastTurn = 0;
const pageTurn = async (): Promise<void> => {
  if (performance.now() - lastTurn < TURN_EVERY_MS) return;
  await yieldToPage();
  lastTurn = performance.now();
};

/** The BVH's leaf size for a device's storage binding limit. A smaller binding needs bigger leaves, fewer nodes. */
const maxLeafFor = (maxBindingBytes: number): number => (maxBindingBytes >= 512 * 1024 * 1024 ? 4 : maxBindingBytes >= 256 * 1024 * 1024 ? 6 : 8);

/**
 * The part's shading vertices, packed in slices of PACK_SLICE_VERTS. Each slice is a view of
 * the mesh, so the words are those of one pass. With `pause`, the page gets a turn between
 * slices, as it should when no photo is waiting.
 */
async function packPartVerts(mesh: PartSection["mesh"], material: BeadMaterial, pause: (() => Promise<void>) | null): Promise<Uint32Array> {
  const nverts = mesh.position.length / 3;
  const out = new Uint32Array(nverts * 4);
  for (let a = 0; a < nverts; a += PACK_SLICE_VERTS) {
    const b = Math.min(nverts, a + PACK_SLICE_VERTS);
    const slice = {
      ...mesh,
      position: mesh.position.subarray(a * 3, b * 3), normal: mesh.normal.subarray(a * 3, b * 3),
      tangent: mesh.tangent.subarray(a * 3, b * 3), word: mesh.word.subarray(a, b),
    };
    packPartVertsInto(slice, material, out.subarray(a * 4, b * 4));
    if (pause !== null && b < nverts) await pause();
  }
  return out;
}

function normalMatrix3x3(m: readonly number[]): [number, number, number, number, number, number, number, number, number] {
  // Inverse transpose of upper 3x3 column-major Mat4.
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = a12 * a20 - a10 * a22;
  const c02 = a10 * a21 - a11 * a20;
  const c10 = a02 * a21 - a01 * a22;
  const c11 = a00 * a22 - a02 * a20;
  const c12 = a01 * a20 - a00 * a21;
  const c20 = a01 * a12 - a02 * a11;
  const c21 = a02 * a10 - a00 * a12;
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  const inv = Math.abs(det) > 1e-18 ? 1 / det : 1;
  return [c00 * inv, c01 * inv, c02 * inv, c10 * inv, c11 * inv, c12 * inv, c20 * inv, c21 * inv, c22 * inv];
}

function invertMat4(m: readonly number[]): Float32Array {
  // Exact cofactor inverse of 4x4 column-major matrix.
  const out = new Float32Array(16);
  const b00 = m[0] * m[5] - m[1] * m[4], b01 = m[0] * m[6] - m[2] * m[4], b02 = m[0] * m[7] - m[3] * m[4];
  const b03 = m[1] * m[6] - m[2] * m[5], b04 = m[1] * m[7] - m[3] * m[5], b05 = m[2] * m[7] - m[3] * m[6];
  const b06 = m[8] * m[13] - m[9] * m[12], b07 = m[8] * m[14] - m[10] * m[12], b08 = m[8] * m[15] - m[11] * m[12];
  const b09 = m[9] * m[14] - m[10] * m[13], b10 = m[9] * m[15] - m[11] * m[13], b11 = m[10] * m[15] - m[11] * m[14];
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-24) return Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  det = 1 / det;
  out[0] = (m[5] * b11 - m[6] * b10 + m[7] * b09) * det;
  out[1] = (m[2] * b10 - m[1] * b11 - m[3] * b09) * det;
  out[2] = (m[13] * b05 - m[14] * b04 + m[15] * b03) * det;
  out[3] = (m[10] * b04 - m[9] * b05 - m[11] * b03) * det;
  out[4] = (m[6] * b08 - m[4] * b11 - m[7] * b07) * det;
  out[5] = (m[0] * b11 - m[2] * b08 + m[3] * b07) * det;
  out[6] = (m[14] * b02 - m[12] * b05 - m[15] * b01) * det;
  out[7] = (m[8] * b05 - m[10] * b02 + m[11] * b01) * det;
  out[8] = (m[4] * b10 - m[5] * b08 + m[7] * b06) * det;
  out[9] = (m[1] * b08 - m[0] * b10 - m[3] * b06) * det;
  out[10] = (m[12] * b04 - m[13] * b02 + m[15] * b00) * det;
  out[11] = (m[9] * b02 - m[8] * b04 - m[11] * b00) * det;
  out[12] = (m[5] * b07 - m[4] * b09 - m[6] * b06) * det;
  out[13] = (m[0] * b09 - m[1] * b07 + m[2] * b06) * det;
  out[14] = (m[13] * b01 - m[12] * b03 - m[14] * b00) * det;
  out[15] = (m[8] * b03 - m[9] * b01 + m[10] * b00) * det;
  return out;
}

function buildStudioData(backdrop: BackdropSection, props: readonly PropItem[]) {
  const meshes = [
    { pos: backdrop.positions, norm: backdrop.normals, idx: backdrop.index, tfm: null as readonly number[] | null, matId: 0 },
    ...props.map((p, i) => ({ pos: p.geometry.positions, norm: p.geometry.normals, idx: p.geometry.index, tfm: p.toWorld, matId: i + 1 })),
  ];
  let totalVerts = 0;
  let totalTris = 0;
  for (const m of meshes) {
    totalVerts += m.pos.length / 3;
    totalTris += m.idx.length / 3;
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const idx = new Uint32Array(totalTris * 3);
  const triMat = new Uint32Array(totalTris);
  let vBase = 0;
  let tBase = 0;
  for (const m of meshes) {
    const nv = m.pos.length / 3;
    const nt = m.idx.length / 3;
    if (m.tfm === null) {
      pos.set(m.pos, vBase * 3);
      norm.set(m.norm, vBase * 3);
    } else {
      const t = m.tfm;
      const nm = normalMatrix3x3(t);
      for (let i = 0; i < nv; i++) {
        const px = m.pos[i * 3], py = m.pos[i * 3 + 1], pz = m.pos[i * 3 + 2];
        pos[(vBase + i) * 3 + 0] = t[0] * px + t[4] * py + t[8] * pz + t[12];
        pos[(vBase + i) * 3 + 1] = t[1] * px + t[5] * py + t[9] * pz + t[13];
        pos[(vBase + i) * 3 + 2] = t[2] * px + t[6] * py + t[10] * pz + t[14];
        const nx = m.norm[i * 3], ny = m.norm[i * 3 + 1], nz = m.norm[i * 3 + 2];
        const rx = nm[0] * nx + nm[1] * ny + nm[2] * nz;
        const ry = nm[3] * nx + nm[4] * ny + nm[5] * nz;
        const rz = nm[6] * nx + nm[7] * ny + nm[8] * nz;
        const inv = 1 / (Math.hypot(rx, ry, rz) || 1);
        norm[(vBase + i) * 3 + 0] = rx * inv;
        norm[(vBase + i) * 3 + 1] = ry * inv;
        norm[(vBase + i) * 3 + 2] = rz * inv;
      }
    }
    for (let i = 0; i < nt; i++) {
      idx[(tBase + i) * 3 + 0] = m.idx[i * 3 + 0] + vBase;
      idx[(tBase + i) * 3 + 1] = m.idx[i * 3 + 1] + vBase;
      idx[(tBase + i) * 3 + 2] = m.idx[i * 3 + 2] + vBase;
      triMat[tBase + i] = m.matId;
    }
    vBase += nv;
    tBase += nt;
  }

  const bvh = buildBvhSync(pos, idx, { maxLeaf: 4 });
  const nodeVec4s = bvh.nodeCount * 4;
  const trisVec4s = totalTris;
  const posVec4s = totalVerts;
  const normVec4s = totalVerts;
  const matsCount = 1 + props.length;
  const matsVec4s = matsCount * 2;

  const trisOff = nodeVec4s;
  const posOff = trisOff + trisVec4s;
  const normOff = posOff + posVec4s;
  const matsOff = normOff + normVec4s;
  const buf = new Uint32Array((matsOff + matsVec4s) * 4);
  const f32 = new Float32Array(buf.buffer);

  buf.set(bvh.nodes, 0);
  for (let i = 0; i < totalTris; i++) {
    const dst = (trisOff + i) * 4;
    buf[dst + 0] = bvh.reorderedIndices[i * 3 + 0];
    buf[dst + 1] = bvh.reorderedIndices[i * 3 + 1];
    buf[dst + 2] = bvh.reorderedIndices[i * 3 + 2];
    buf[dst + 3] = triMat[bvh.triOrder[i]];
  }
  for (let i = 0; i < totalVerts; i++) {
    const pDst = (posOff + i) * 4;
    const nDst = (normOff + i) * 4;
    f32[pDst + 0] = pos[i * 3 + 0];
    f32[pDst + 1] = pos[i * 3 + 1];
    f32[pDst + 2] = pos[i * 3 + 2];
    f32[nDst + 0] = norm[i * 3 + 0];
    f32[nDst + 1] = norm[i * 3 + 1];
    f32[nDst + 2] = norm[i * 3 + 2];
  }
  const writeMat = (matIdx: number, albedo: readonly [number, number, number], roughness: number, catcher: boolean, texture: number) => {
    const o = (matsOff + matIdx * 2) * 4;
    f32[o + 0] = albedo[0];
    f32[o + 1] = albedo[1];
    f32[o + 2] = albedo[2];
    f32[o + 3] = roughness;
    f32[o + 4] = catcher ? 1 : 0;
    f32[o + 5] = texture;
  };
  writeMat(0, backdrop.albedo, backdrop.roughness, backdrop.shadowCatcher, backdrop.texture);
  for (let i = 0; i < props.length; i++) writeMat(i + 1, props[i].albedo, props[i].roughness, false, 0);

  return { u32: buf, trisOff, posOff, normOff, matsOff };
}

/** Bytes copied into a GPU buffer per page turn when the upload runs ahead of a photo. */
const UPLOAD_SLICE_BYTES = 16 << 20;

/** uploadStorage in slices, the page getting a turn between them. Same buffer contents. */
async function uploadStorageInSlices(device: GPUDevice, src: ArrayBufferView, pause: (() => Promise<void>) | null): Promise<GPUBuffer> {
  if (pause === null || src.byteLength <= UPLOAD_SLICE_BYTES) return uploadStorage(device, src);
  const buffer = device.createBuffer({ size: Math.max(16, alignUp(src.byteLength, 4)), usage: USAGE.STORAGE | USAGE.COPY_DST });
  for (let at = 0; at < src.byteLength; at += UPLOAD_SLICE_BYTES) {
    device.queue.writeBuffer(buffer, at, src.buffer, src.byteOffset + at, Math.min(UPLOAD_SLICE_BYTES, src.byteLength - at));
    await pause();
  }
  return buffer;
}

function uploadStorage(device: GPUDevice, src: ArrayBufferView, extraUsage = 0): GPUBuffer {
  const size = Math.max(16, alignUp(src.byteLength, 4));
  const buffer = device.createBuffer({ size, usage: USAGE.STORAGE | USAGE.COPY_DST | extraUsage });
  device.queue.writeBuffer(buffer, 0, src.buffer, src.byteOffset, src.byteLength);
  return buffer;
}

const hdrDecoded = new Map<string, Promise<WorldImage>>();
function loadHdrImage(hdrId: string): Promise<WorldImage> {
  let pending = hdrDecoded.get(hdrId);
  if (!pending) {
    pending = fetch(new URL(`${BASE}hdr/${hdrId}.hdr`, location.href).href)
      .then(async (res) => {
        if (!res.ok) throw new Error(`${hdrId}.hdr: HTTP ${res.status}`);
        return decodeRgbe(new Uint8Array(await res.arrayBuffer()));
      })
      .catch((error: unknown) => {
        hdrDecoded.delete(hdrId);
        throw error;
      });
    hdrDecoded.set(hdrId, pending);
  }
  return pending;
}

/** Development builds only: `?no-webgpu` turns the engine off, to try the fallback engines. */
const switchedOff = (): boolean => import.meta.env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("no-webgpu");

/** Whether a scene with `tris` part triangles is past what one storage binding or buffer can hold. */
function tooBig(scene: Scene, tris: number, maxBindingBytes: number, maxBufferBytes: number): boolean {
  const verts = scene.part ? scene.part.mesh.position.length / 3 : 0;
  const accumBytes = Math.max(16, scene.film.width * scene.film.height * (scene.backdrop.shadowCatcher ? 5 : 3) * 16);
  return Math.max(verts * 12, tris * 12, verts * 16, accumBytes) > maxBindingBytes || accumBytes > maxBufferBytes;
}

/** A world image with its importance tables packed for the shader, and its power for light picking. */
async function loadWorld(hdrId: string): Promise<WorldData> {
  const hdrData: HdrImportanceData = buildHdrCdf(await loadHdrImage(hdrId));
  const packed = new Float32Array(hdrData.rgba.length + hdrData.marginalCdf.length + hdrData.condCdf.length + hdrData.pdfMap.length);
  let at = 0;
  packed.set(hdrData.rgba, at); at += hdrData.rgba.length;
  packed.set(hdrData.marginalCdf, at); at += hdrData.marginalCdf.length;
  packed.set(hdrData.condCdf, at); at += hdrData.condCdf.length;
  packed.set(hdrData.pdfMap, at);
  let envPower = 0;
  const dTheta = Math.PI / hdrData.height;
  const dPhi = (2 * Math.PI) / hdrData.width;
  for (let y = 0; y < hdrData.height; y++) {
    const sinT = Math.sin(((y + 0.5) * Math.PI) / hdrData.height);
    const rowW = sinT * dTheta * dPhi * 0.5;
    for (let x = 0; x < hdrData.width; x++) {
      const o = (y * hdrData.width + x) * 4;
      const lum = (hdrData.rgba[o] + hdrData.rgba[o + 1] + hdrData.rgba[o + 2]) * (1 / 3);
      envPower += lum * rowW;
    }
  }
  return { width: hdrData.width, height: hdrData.height, envPower, packed };
}

export function webgpuEngine(options: WebGpuEngineOptions = {}): PhotoEngine {
  let tRuntime = 0;
  const keeper: GpuKeeper<GPUAdapter, GPUDevice, GpuRuntime> = new GpuKeeper({
    requestAdapter: async () => {
      const gpu = typeof navigator === "undefined" ? undefined : navigator.gpu;
      if (!gpu) throw new Error("no WebGPU in this browser");
      return gpu.requestAdapter({ powerPreference: "high-performance" });
    },
    requestDevice: async (adapter) => {
      tRuntime = performance.now();
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
          maxBufferSize: adapter.limits.maxBufferSize,
          maxStorageBuffersPerShaderStage: Math.min(16, adapter.limits.maxStorageBuffersPerShaderStage),
        },
      });
      measureStage("rt-device", tRuntime);
      return device;
    },
    build: async (device) => {
      const compileShader = async (label: string, code: string) => {
        const module = device.createShaderModule({ label, code });
        const info = await module.getCompilationInfo();
        const errors = info.messages.filter((m) => m.type === "error");
        if (errors.length > 0) {
          throw new Error(`${label} WGSL error: ${errors.map((e) => `L${e.lineNum}:${e.linePos} ${e.message}`).join(" | ")}`);
        }
        return module;
      };
      const [traceModule, resolveModule] = await Promise.all([
        compileShader("path-trace", PATH_TRACE_WGSL),
        compileShader("resolve", RESOLVE_WGSL),
      ]);
      measureStage("rt-modules", tRuntime);
      const [tracePipeline, resolvePipeline] = await Promise.all([
        device.createComputePipelineAsync({ layout: "auto", compute: { module: traceModule, entryPoint: "main" } }),
        device.createComputePipelineAsync({ layout: "auto", compute: { module: resolveModule, entryPoint: "main" } }),
      ]);
      measureStage("rt-pipelines", tRuntime);
      return {
        device, tracePipeline, resolvePipeline, ggxData: packGgxTables(),
        maxBindingBytes: device.limits.maxStorageBufferBindingSize,
        maxBufferBytes: device.limits.maxBufferSize,
      };
    },
    onLost: () => { cache.release(); },
    now: Date.now,
    retryMs: RETRY_RUNTIME_MS,
  });
  const cache: SceneCache = new SceneCache({
    hiddenFacesSettled, visibleTriangles, visiblePart, visiblePartInSlices,
    buildBvh: (positions, indices, opts) => buildBvhParallel(positions, indices, opts),
    packPartVerts, buildStudio: buildStudioData, loadWorld,
    upload: uploadStorageInSlices, pause: pageTurn, maxLeafFor, measure: measureStage,
    setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>); },
    ...(typeof document === "undefined" ? {} : {
      visibility: {
        hidden: () => document.visibilityState === "hidden",
        onChange: (fn: () => void) => { document.addEventListener("visibilitychange", fn); return () => { document.removeEventListener("visibilitychange", fn); }; },
      },
    }),
    idleMs: IDLE_MS,
    busy: () => keeper.holding,
  }, () => {
    // Everything was let go. A device only a head start or a warm-up used goes too; one a photo used stays, as before.
    keeper.dropUnused(cache.rendering > 0 || cache.preparing);
  });
  const getRuntime = (): Promise<GpuRuntime> => keeper.runtime();
  const getAdapter = (): Promise<GPUAdapter> => keeper.adapter();

  /** The BVH's leaf size, from the adapter's limit, which the device asks for in full. */
  const maxLeafOf = (adapter: GPUAdapter): Promise<number> => Promise.resolve(maxLeafFor(adapter.limits.maxStorageBufferBindingSize));

  return {
    id: "webgpu",
    fits: async (scene, signal) => {
      if (switchedOff()) return { reason: "switched off by ?no-webgpu" };
      if (typeof navigator === "undefined" || !("gpu" in navigator)) {
        return { reason: "no WebGPU in this browser" };
      }
      const hold = keeper.take();
      const wait = <T>(work: Promise<T>) => signal ? untilCancelled(work, signal) : work;
      try {
        // The BVH needs only the CPU and the hidden faces: it starts now, while the device and pipelines come up,
        // unless the adapter's limits already say the scene cannot fit (the device gets those limits in full).
        const adapter = await wait(getAdapter());
        const allTris = scene.part ? scene.part.mesh.index.length / 3 : 0;
        if (scene.part && !tooBig(scene, allTris, adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize)) void cache.startEarly(scene.part.mesh, maxLeafOf(adapter));
        const tFits = performance.now();
        const [rt] = await wait(Promise.all([
          getRuntime().finally(() => { measureStage("fits-device", tFits); }),
          scene.part ? hiddenFacesSettled(scene.part.mesh).finally(() => { measureStage("fits-hidden", tFits); }) : null,
        ]));
        if (tooBig(scene, scene.part ? visibleTriangles(scene.part.mesh) : 0, rt.maxBindingBytes, rt.maxBufferBytes)) {
          if (cache.rendering === 0) cache.stopEarly(undefined);
          return { reason: `scene exceeds GPU buffer limit (${(rt.maxBindingBytes / 1048576).toFixed(0)} MiB)` };
        }
        return true;
      } catch (error) {
        // No device here: the BVH begun for it would only take the CPU from the fallback engine.
        if (cache.rendering === 0) cache.stopEarly(undefined);
        if (error instanceof SetupTimeout) throw error;
        return { reason: error instanceof Error ? error.message : String(error) };
      } finally {
        // What fits started (the early BVH, the device) goes on the clock now: the desk may never call the render,
        // a press cancelled during fits among them. The render's start stops the clock; the hold is still taken here.
        if (cache.rendering === 0 && !cache.preparing) cache.scheduleEviction();
        hold.release();
      }
    },
    warm: () => {
      if (switchedOff()) return;
      warmBvhWasm();
      if (keeper.started || typeof navigator === "undefined" || !("gpu" in navigator) || keeper.failedRecently) return;
      // A hidden tab would let the device go as soon as it was up.
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      // A device no photo uses goes with the buffers, on the same 2 min clock.
      getRuntime().then(() => { if (cache.rendering === 0 && !cache.preparing) cache.scheduleEviction(); }, () => {});
    },
    prepare: async (scene, signal, returning = false) => {
      if (switchedOff()) return;
      // The head start's own fit check: no WebGPU, a recent failure, or a scene the adapter's limits cannot hold.
      if (typeof navigator === "undefined" || !("gpu" in navigator) || keeper.failedRecently || scene.part === null) return;
      const adapter = await getAdapter().catch(() => null);
      if (adapter === null || tooBig(scene, scene.part.mesh.index.length / 3, adapter.limits.maxStorageBufferBindingSize, adapter.limits.maxBufferSize)) return;
      await cache.prepare(scene, signal, getRuntime, maxLeafOf(adapter), returning);
      // A head start cut short before it held anything leaves a device only it used: put that on the clock too.
      if (keeper.started && !cache.holdsAnything && cache.rendering === 0 && !cache.preparing) cache.scheduleEviction();
    },
    render: async (scene, onPass, signal) => {
      // A press cancelled before its render began leaves what its fits started (the early BVH, a device
      // no photo used): put it on the clock, as a finished render's is.
      const leaveIdle = () => { if (cache.rendering === 0 && !cache.preparing) cache.scheduleEviction(); };
      if (signal.aborted && signal.reason !== "finish") {
        leaveIdle();
        throw signal.reason;
      }
      const tStart = performance.now();
      // Until the render counts as running, an eviction must leave the device it is about to use.
      const hold = keeper.take();
      let rt: GpuRuntime;
      try {
        rt = await untilCancelled(getRuntime(), signal);
        if (scene.part) await untilCancelled(hiddenFacesSettled(scene.part.mesh), signal);
        measureStage("gpu-ready", tStart);
        if (signal.aborted && signal.reason !== "finish") throw signal.reason;
        // Another part's head start stops; this part's goes on, and nothing is evicted under the render.
      } catch (error) {
        hold.release();
        leaveIdle();
        throw error;
      }
      const { device } = rt;
      const triCount = scene.part ? visibleTriangles(scene.part.mesh) : 0;

      let bvhMs = 0;
      let bvhCached = false;
      const tUpload0 = performance.now();

      let scopesOpen = false;
      const transients: GPUBuffer[] = [];
      let accumBuf: GPUBuffer | null = null;
      let outRgbaBuf: GPUBuffer | null = null;
      let outAlbBuf: GPUBuffer | null = null;
      let outNrmBuf: GPUBuffer | null = null;
      let readRgbaBuf: GPUBuffer | null = null;
      let readAlbBuf: GPUBuffer | null = null;
      let readNrmBuf: GPUBuffer | null = null;

      // Begun just before the try whose finally ends it, with nothing between that can throw.
      cache.beginRender(scene);
      keeper.markUsed();
      hold.release();
      try {
        device.pushErrorScope("out-of-memory");
        device.pushErrorScope("validation");
        scopesOpen = true;
        const resources = await untilCancelled(cache.serialized(() => cache.ensure(scene, rt, signal)), signal);
        bvhMs = resources.bvhMs;
        bvhCached = resources.bvhCached;
        if (cache.studio === null || cache.hdr === null) throw new Error("the studio or world did not upload");
        const studio = cache.studio;
        const hdrCache = cache.hdr;

        // 5. Aux buffer: GGX LUTs + Blackman-Harris CDF + Emitters
        const bhCdf = buildBlackmanHarrisCdf(scene.film.filterWidthPx, 65);
        const emitters = scene.lights.emitters;
        const emStride = 24;
        const auxFloats = new Float32Array(GGX_TABLE_FLOATS + bhCdf.length + Math.max(1, emitters.length) * emStride);
        const auxU32 = new Uint32Array(auxFloats.buffer);
        auxFloats.set(rt.ggxData, 0);
        const bhOff = GGX_TABLE_FLOATS;
        auxFloats.set(bhCdf, bhOff);
        const emOff = bhOff + bhCdf.length;
        let totalEmitterWeightPart = 0;
        let totalEmitterWeightStudio = 0;
        for (let i = 0; i < emitters.length; i++) {
          const e = emitters[i];
          const [sx, sy] = e.sizeM;
          const area = e.shape === "ellipse" ? Math.PI * 0.25 * sx * sy : sx * sy;
          const areaInv = 1 / Math.max(area, 1e-8);
          let tanHalf = 0;
          let normSpread = 0;
          let approxPower = 0;
          if (e.kind === "area") {
            if (e.spreadRad < Math.PI - 1e-4) {
              const hs = 0.5 * Math.max(e.spreadRad, 0);
              tanHalf = Math.tan(hs);
              normSpread = hs > 0 ? (hs > 0.05 ? 1 / (tanHalf - hs) : 3 / hs ** 3) : 1e30;
            }
            approxPower = Math.max(e.powerW, 1e-4);
          } else {
            approxPower = Math.max(0.5 * (e.topRadiance + e.bottomRadiance) * area * Math.PI, 1e-4);
          }
          totalEmitterWeightPart += approxPower;
          if (!e.partOnly) totalEmitterWeightStudio += approxPower;
          const b = emOff + i * emStride;
          auxFloats[b + 0] = e.centre[0]; auxFloats[b + 1] = e.centre[1]; auxFloats[b + 2] = e.centre[2];
          auxU32[b + 3] = (e.kind === "scrim" ? 1 : 0) | (e.shape === "ellipse" ? 2 : 0) | (e.partOnly ? 4 : 0);
          auxFloats[b + 4] = e.xAxis[0]; auxFloats[b + 5] = e.xAxis[1]; auxFloats[b + 6] = e.xAxis[2]; auxFloats[b + 7] = sx;
          auxFloats[b + 8] = e.yAxis[0]; auxFloats[b + 9] = e.yAxis[1]; auxFloats[b + 10] = e.yAxis[2]; auxFloats[b + 11] = sy;
          auxFloats[b + 12] = e.normal[0]; auxFloats[b + 13] = e.normal[1]; auxFloats[b + 14] = e.normal[2]; auxFloats[b + 15] = areaInv;
          auxFloats[b + 16] = e.color[0]; auxFloats[b + 17] = e.color[1]; auxFloats[b + 18] = e.color[2];
          auxFloats[b + 19] = e.kind === "area" ? e.powerW : e.topRadiance;
          auxFloats[b + 20] = e.kind === "area" ? e.spreadRad : e.bottomRadiance;
          auxFloats[b + 21] = tanHalf;
          auxFloats[b + 22] = normSpread;
          auxFloats[b + 23] = approxPower;
        }
        const auxBuf = uploadStorage(device, auxFloats);
        transients.push(auxBuf);

        // Dummy empty part buffers if scene.part is null (do not mix with stale cached part buffers).
        const dummyStorage = (data: Float32Array | Uint32Array) => {
          const buf = uploadStorage(device, data);
          transients.push(buf);
          return buf;
        };
        const partPosBuf = scene.part && cache.partBlas ? cache.partBlas.posBuf : dummyStorage(new Float32Array(4));
        const partVertsBuf = scene.part && cache.partShading ? cache.partShading.vertsBuf : dummyStorage(new Uint32Array(4));
        const partTrisBuf = scene.part && cache.partBlas ? cache.partBlas.trisBuf : dummyStorage(new Uint32Array(4));
        const partNodesBuf = scene.part && cache.partBlas ? cache.partBlas.nodesBuf : dummyStorage(new Uint32Array(BVH_NODE_WORDS));

        // 6. Film & output buffers
        const { width, height, samples } = scene.film;
        const npix = width * height;
        const hasSc = scene.backdrop.shadowCatcher;
        const accumVec4s = npix * 3 + (hasSc ? npix * 2 : 0);
        accumBuf = device.createBuffer({ size: Math.max(16, accumVec4s * 16), usage: USAGE.STORAGE | USAGE.COPY_DST });
        // Zero initialize accumBuf via queue (WebGPU guarantees zero-init on creation!)
        const frameBytes = npix * 16;
        outRgbaBuf = device.createBuffer({ size: frameBytes, usage: USAGE.STORAGE | USAGE.COPY_SRC });
        outAlbBuf = device.createBuffer({ size: frameBytes, usage: USAGE.STORAGE | USAGE.COPY_SRC });
        outNrmBuf = device.createBuffer({ size: frameBytes, usage: USAGE.STORAGE | USAGE.COPY_SRC });
        readRgbaBuf = device.createBuffer({ size: frameBytes, usage: USAGE.MAP_READ | USAGE.COPY_DST });
        readAlbBuf = device.createBuffer({ size: frameBytes, usage: USAGE.MAP_READ | USAGE.COPY_DST });
        readNrmBuf = device.createBuffer({ size: frameBytes, usage: USAGE.MAP_READ | USAGE.COPY_DST });

        const traceUniformBuf = device.createBuffer({ size: PARAMS_VEC4S * 16, usage: USAGE.UNIFORM | USAGE.COPY_DST });
        const resolveUniformBuf = device.createBuffer({ size: 16, usage: USAGE.UNIFORM | USAGE.COPY_DST });
        transients.push(traceUniformBuf, resolveUniformBuf);

        // Precompute static camera basis & transforms
        const cam = scene.camera;
        const fx = cam.target[0] - cam.position[0], fy = cam.target[1] - cam.position[1], fz = cam.target[2] - cam.position[2];
        const fLen = 1 / (Math.hypot(fx, fy, fz) || 1);
        const fwd: [number, number, number] = [fx * fLen, fy * fLen, fz * fLen];
        const rx = fwd[1] * cam.up[2] - fwd[2] * cam.up[1];
        const ry = fwd[2] * cam.up[0] - fwd[0] * cam.up[2];
        const rz = fwd[0] * cam.up[1] - fwd[1] * cam.up[0];
        const rLen = 1 / (Math.hypot(rx, ry, rz) || 1);
        const right: [number, number, number] = [rx * rLen, ry * rLen, rz * rLen];
        const up: [number, number, number] = [
          right[1] * fwd[2] - right[2] * fwd[1],
          right[2] * fwd[0] - right[0] * fwd[2],
          right[0] * fwd[1] - right[1] * fwd[0],
        ];
        const partToWorld = scene.part ? Float32Array.from(scene.part.toWorld) : Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
        const worldToPart = invertMat4(Array.from(partToWorld));

        const traceBg = device.createBindGroup({
          layout: rt.tracePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: traceUniformBuf } },
            { binding: 1, resource: { buffer: partPosBuf } },
            { binding: 2, resource: { buffer: partVertsBuf } },
            { binding: 3, resource: { buffer: partTrisBuf } },
            { binding: 4, resource: { buffer: partNodesBuf } },
            { binding: 5, resource: { buffer: studio.buf } },
            { binding: 6, resource: { buffer: hdrCache.buf } },
            { binding: 7, resource: { buffer: auxBuf } },
            { binding: 8, resource: { buffer: accumBuf } },
          ],
        });
        const resolveBg = device.createBindGroup({
          layout: rt.resolvePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: resolveUniformBuf } },
            { binding: 1, resource: { buffer: accumBuf } },
            { binding: 2, resource: { buffer: outRgbaBuf } },
            { binding: 3, resource: { buffer: outAlbBuf } },
            { binding: 4, resource: { buffer: outNrmBuf } },
          ],
        });

        const paramsAb = new ArrayBuffer(PARAMS_VEC4S * 16);
        const pU32 = new Uint32Array(paramsAb);
        const pF32 = new Float32Array(paramsAb);
        pU32[0] = width; pU32[1] = height;
        pU32[7] = samples;
        pU32[8] = scene.film.maxBounces; pU32[9] = scene.film.diffuseBounces; pU32[10] = scene.film.glossyBounces;
        pU32[11] = scene.film.transparent ? 1 : 0;
        pU32[12] = scene.part ? 1 : 0; pU32[13] = hasSc ? 1 : 0;
        pU32[14] = scene.lights.floorCards ? 1 : 0; pU32[15] = emitters.length;
        pU32[16] = studio.trisOff; pU32[17] = studio.posOff; pU32[18] = studio.normOff; pU32[19] = studio.matsOff;
        pU32[20] = bhOff; pU32[21] = emOff; pU32[22] = bhCdf.length; pU32[23] = 0;
        pU32[24] = hdrCache.width; pU32[25] = hdrCache.height;

        pF32[28] = scene.film.clampDirect; pF32[29] = scene.film.clampIndirect; pF32[30] = scene.film.filterWidthPx; pF32[31] = totalEmitterWeightStudio;
        pF32[32] = cam.position[0]; pF32[33] = cam.position[1]; pF32[34] = cam.position[2]; pF32[35] = cam.fovYRad;
        pF32[36] = right[0]; pF32[37] = right[1]; pF32[38] = right[2]; pF32[39] = cam.apertureRadiusM;
        pF32[40] = up[0]; pF32[41] = up[1]; pF32[42] = up[2]; pF32[43] = cam.focusDistanceM;
        pF32[44] = fwd[0]; pF32[45] = fwd[1]; pF32[46] = fwd[2]; pF32[47] = cam.clipStartM;
        pF32[48] = scene.world.strength; pF32[49] = scene.world.rotationRad;
        pF32[50] = scene.world.strength * hdrCache.envPower; pF32[51] = totalEmitterWeightPart;

        const fc = scene.lights.floorCards;
        pF32[52] = fc?.centre[0] ?? 0; pF32[53] = fc?.centre[1] ?? 0; pF32[54] = fc?.centre[2] ?? 0; pF32[55] = fc?.innerRadiusM ?? 0;
        pF32[56] = fc?.outerRadiusM ?? 0; pF32[57] = fc?.keyRadiance ?? 0; pF32[58] = fc?.farRadiance ?? 0; pF32[59] = fc?.keyAzimuthRad ?? 0;
        pF32.set(partToWorld, 60);
        pF32.set(worldToPart, 76);

        const pMat = scene.part?.material;
        pF32[92] = pMat?.surfaceWear ?? 0;
        pF32[93] = pMat?.dust ?? 0;
        pF32[94] = ROUGH_MIN;
        pF32[95] = 0;
        pU32[26] = writePartPalette(pMat, pF32, PALETTE_FLOAT_OFFSET);
        pU32[27] = 0;

        const uploadMs = performance.now() - tUpload0;
        measureStage("resources", tUpload0);
        const tSample0 = performance.now();

        const rgbaOut = frameFloats(npix * 4);
        let doneSamples = 0;
        let lastPassAt = performance.now();

        const resolveAndRead = async (sampleCount: number, withGuides: boolean) => {
          const rUni = new Uint32Array([width, height, sampleCount, hasSc ? 1 : 0]);
          device.queue.writeBuffer(resolveUniformBuf, 0, rUni);
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(rt.resolvePipeline);
          pass.setBindGroup(0, resolveBg);
          pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
          pass.end();
          enc.copyBufferToBuffer(outRgbaBuf!, 0, readRgbaBuf!, 0, frameBytes);
          if (withGuides) {
            enc.copyBufferToBuffer(outAlbBuf!, 0, readAlbBuf!, 0, frameBytes);
            enc.copyBufferToBuffer(outNrmBuf!, 0, readNrmBuf!, 0, frameBytes);
          }
          device.queue.submit([enc.finish()]);
          if (withGuides) {
            await Promise.all([readRgbaBuf!.mapAsync(MAP_MODE_READ), readAlbBuf!.mapAsync(MAP_MODE_READ), readNrmBuf!.mapAsync(MAP_MODE_READ)]);
            rgbaOut.set(new Float32Array(readRgbaBuf!.getMappedRange()));
            const albOut = new Float32Array(readAlbBuf!.getMappedRange().slice(0));
            const nrmOut = new Float32Array(readNrmBuf!.getMappedRange().slice(0));
            readRgbaBuf!.unmap();
            readAlbBuf!.unmap();
            readNrmBuf!.unmap();
            return { albOut, nrmOut };
          }
          await readRgbaBuf!.mapAsync(MAP_MODE_READ);
          rgbaOut.set(new Float32Array(readRgbaBuf!.getMappedRange()));
          readRgbaBuf!.unmap();
          return null;
        };

        // The GPU keeps up to SAMPLES_IN_FLIGHT samples queued, so it never waits for the page between
        // tiles or samples. A refining pass is resolved in queue order after the samples it holds and read
        // back while later samples run; the next one is not started until it has been handed over.
        const inFlight: Promise<unknown>[] = [];
        let preview: Promise<void> | null = null;
        let previewClosed = false;
        const startPreview = (sampleCount: number) => {
          const rUni = new Uint32Array([width, height, sampleCount, hasSc ? 1 : 0]);
          device.queue.writeBuffer(resolveUniformBuf, 0, rUni);
          const enc = device.createCommandEncoder();
          const pass = enc.beginComputePass();
          pass.setPipeline(rt.resolvePipeline);
          pass.setBindGroup(0, resolveBg);
          pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
          pass.end();
          enc.copyBufferToBuffer(outRgbaBuf!, 0, readRgbaBuf!, 0, frameBytes);
          device.queue.submit([enc.finish()]);
          const read = readRgbaBuf!;
          preview = read.mapAsync(MAP_MODE_READ).then(() => {
            if (previewClosed) {
              // The render ended while this pass was in flight; its buffers are being destroyed.
              read.unmap();
              return;
            }
            rgbaOut.set(new Float32Array(read.getMappedRange()));
            read.unmap();
            lastPassAt = performance.now();
            if (!signal.aborted || signal.reason === "finish") {
              onPass({ width, height, samples: sampleCount, rgba: rgbaOut }, sampleCount / samples);
            }
          }, () => {}).finally(() => { preview = null; });
        };

        let tile: number = TILE_START;
        let lastDoneAt: number | null = null;
        let lastInterval = 0;
        let finishing = signal.aborted && signal.reason === "finish";
        try {
          for (let s = 0; s < samples; s++) {
            if (signal.aborted) {
              if (signal.reason === "finish" && doneSamples > 0) { finishing = true; break; }
              if (signal.reason !== "finish") throw signal.reason;
            }
            const tileSize = tile;
            for (let ty = 0; ty < height; ty += tileSize) {
              const th = Math.min(tileSize, height - ty);
              for (let tx = 0; tx < width; tx += tileSize) {
                const tw = Math.min(tileSize, width - tx);
                if (signal.aborted && signal.reason !== "finish") throw signal.reason;
                pU32[2] = tx; pU32[3] = ty;
                pU32[4] = tw; pU32[5] = th;
                pU32[6] = s;
                device.queue.writeBuffer(traceUniformBuf, 0, paramsAb);
                const enc = device.createCommandEncoder();
                const pass = enc.beginComputePass();
                pass.setPipeline(rt.tracePipeline);
                pass.setBindGroup(0, traceBg);
                pass.dispatchWorkgroups(Math.ceil(tw / 8), Math.ceil(th / 8), 1);
                pass.end();
                device.queue.submit([enc.finish()]);
              }
            }
            doneSamples = s + 1;
            inFlight.push(device.queue.onSubmittedWorkDone());
            // A cancel does not wait for the GPU: work already queued finishes on its own.
            if (inFlight.length >= SAMPLES_IN_FLIGHT) {
              await untilCancelled(inFlight.shift()!, signal);
              // With the queue full, samples finish one GPU sample apart: that pace sizes the next dispatches.
              const now = performance.now();
              if (lastDoneAt !== null) {
                // The slower of the last two intervals: one late callback must not make the next dispatches bigger.
                const interval = now - lastDoneAt;
                // Two intervals before any change; then the slower of the last two.
                if (lastInterval > 0) {
                  const msPerPixel = Math.max(interval, lastInterval) / npix;
                  const fits = (size: number) => Math.min(size, width) * Math.min(size, height) * msPerPixel <= DISPATCH_BUDGET_MS;
                  tile = TILE_SIZES.filter(fits).at(-1) ?? TILE_SIZES[0];
                }
                lastInterval = interval;
              }
              lastDoneAt = now;
            }
            if (signal.aborted && signal.reason !== "finish") throw signal.reason;
            const now = performance.now();
            if (doneSamples < samples && !finishing && preview === null && (doneSamples === 1 || now - lastPassAt >= PASS_INTERVAL_MS)) {
              startPreview(doneSamples);
            }
            if (signal.aborted && signal.reason === "finish") break;
          }
          // The final resolve below reuses the readback buffer, so a refining pass still in flight lands first.
          if (preview) await untilCancelled(preview, signal);
        } finally {
          previewClosed = true;
        }

        const samplingMs = performance.now() - tSample0;
        measureStage("sampling", tSample0);
        const tRead0 = performance.now();
        const guides = await untilCancelled(resolveAndRead(Math.max(1, doneSamples), true), signal);
        const readbackMs = performance.now() - tRead0;
        measureStage("readback", tRead0);

        scopesOpen = false;
        const [validation, oom] = await untilCancelled(Promise.all([device.popErrorScope(), device.popErrorScope()]), signal);
        const gpuErr = validation ?? oom;
        if (gpuErr) throw new Error(`WebGPU error: ${gpuErr.message}`);

        const vramBytes = cache.bytes + accumVec4s * 16 + frameBytes * 3;
        options.onStats?.({
          bvhMs, uploadMs, samplingMs, readbackMs, totalMs: performance.now() - tStart,
          triangles: triCount, nodes: cache.partBlas?.nodeCount ?? 0, vramBytes, bvhCached,
        });

        return {
          width, height, samples: Math.max(1, doneSamples), rgba: rgbaOut,
          albedo: guides?.albOut, normal: guides?.nrmOut,
        };
      } catch (error) {
        if (scopesOpen) {
          scopesOpen = false;
          // Both pops close their scopes now. A failed or cancelled render must not hold
          // the next photo hostage waiting for diagnostics from an unresponsive device.
          void device.popErrorScope().catch(() => null);
          void device.popErrorScope().catch(() => null);
        }
        throw error;
      } finally {
        for (const b of transients) b.destroy();
        accumBuf?.destroy();
        outRgbaBuf?.destroy();
        outAlbBuf?.destroy();
        outNrmBuf?.destroy();
        readRgbaBuf?.destroy();
        readAlbBuf?.destroy();
        readNrmBuf?.destroy();
        cache.endRender();
      }
    },
  };
}
