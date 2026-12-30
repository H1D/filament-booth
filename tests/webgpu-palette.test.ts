import { describe, expect, test } from "vitest";
import { PLATE_EPS, packBeadWord, type BeadMesh } from "../src/print";
import type { BeadMaterial, LayerTable, PlateFace } from "../src/scene";
import {
  MAX_PALETTE_SLOTS,
  PALETTE_SLOT_FLOATS,
  packPartVertsInto,
  writePartPalette,
} from "../src/photo/webgpu";

function layersWith(rough: number, flatten = 1): LayerTable {
  return {
    count: 2,
    rough: Float32Array.of(rough, rough, rough, rough, rough, rough, rough, rough),
    flatten: Float32Array.of(flatten, flatten),
    heat: Float32Array.of(0, 0),
  };
}

function makeMaterial(overrides: Partial<BeadMaterial> = {}): BeadMaterial {
  const plate: PlateFace = overrides.plate ?? {
    textured: true,
    rough: 0.45,
    roughUnresolved: 0.5,
    grainPerM: 5882,
    bumpDistanceM: 5e-5,
  };
  return {
    baseColor: overrides.baseColor ?? [0.2, 0.4, 0.6],
    ior: overrides.ior ?? 1.46,
    anisotropy: overrides.anisotropy ?? 0.35,
    layers: overrides.layers ?? layersWith(0.3),
    speedGain: overrides.speedGain ?? 0,
    mottleScale: overrides.mottleScale ?? 300,
    mottleAmp: overrides.mottleAmp ?? 0.04,
    surfaceWear: overrides.surfaceWear ?? 0,
    dust: overrides.dust ?? 0,
    subsurface: overrides.subsurface ?? 0.1,
    plate,
    overlay: overrides.overlay ?? "print",
    ...(overrides.palette ? { palette: overrides.palette } : {}),
  };
}

/** Matches WGSL unpack2x16snorm(word).x (low 16 bits). */
function unpackSnorm16Lo(word: number): number {
  const raw = word & 0xffff;
  const signed = raw >= 0x8000 ? raw - 0x10000 : raw;
  return Math.max(signed / 32767, -1);
}

/** Matches WGSL unpack2x16float(word).y (high 16 bits, IEEE 754 binary16). */
function unpackHalfHi(word: number): number {
  const h = (word >>> 16) & 0xffff;
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
  if (exp === 31) return mant ? Number.NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

describe("WebGPU multicolour packing", () => {
  test("packs plate bit and all 8 slots into word 1 without corrupting normal Z", () => {
    const nverts = 16;
    const position = new Float32Array(nverts * 3);
    const normal = new Int16Array(nverts * 3);
    const tangent = new Int16Array(nverts * 3);
    const word = new Float32Array(nverts);
    const index = new Uint32Array(nverts);
    const nzTargets = [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 1];

    const palette: BeadMaterial[] = [];
    for (let slot = 0; slot < MAX_PALETTE_SLOTS; slot++) {
      palette.push(makeMaterial({
        baseColor: [slot / 7, 1 - slot / 7, 0.5],
        layers: layersWith(0.15 + slot * 0.1),
      }));
    }
    const material = makeMaterial({ ...palette[0], palette });

    for (let slot = 0; slot < MAX_PALETTE_SLOTS; slot++) {
      for (let onPlate = 0; onPlate < 2; onPlate++) {
        const v = slot * 2 + onPlate;
        const nz = nzTargets[slot];
        const nx = Math.sqrt(Math.max(0, 1 - nz * nz));
        position[v * 3 + 0] = v * 0.001;
        position[v * 3 + 1] = 0;
        position[v * 3 + 2] = onPlate ? 0 : PLATE_EPS * 10;
        normal[v * 3 + 0] = Math.round(nx * 32767);
        normal[v * 3 + 1] = 0;
        normal[v * 3 + 2] = Math.round(nz * 32767);
        tangent[v * 3 + 0] = 32767;
        word[v] = packBeadWord(1, 0, 50, slot);
        index[v] = v;
      }
    }

    const mesh: BeadMesh = {
      position,
      normal,
      tangent,
      word,
      index,
      tris: 0,
      layerCount: 2,
      layerHeightM: 0.0002,
      vRefMmS: 100,
      bboxM: { min: [0, 0, 0], max: [0.02, 0.01, 0.01] },
    };

    const out = new Uint32Array(nverts * 4);
    packPartVertsInto(mesh, material, out);

    for (let slot = 0; slot < MAX_PALETTE_SLOTS; slot++) {
      for (let onPlate = 0; onPlate < 2; onPlate++) {
        const v = slot * 2 + onPlate;
        const w1 = out[v * 4 + 1];
        const w3 = out[v * 4 + 3];
        expect(unpackSnorm16Lo(w1)).toBeCloseTo(nzTargets[slot], 3);
        expect((w1 >>> 16) & 1).toBe(onPlate);
        expect((w1 >>> 17) & 7).toBe(slot);
        expect(unpackHalfHi(w3)).toBeCloseTo(0.15 + slot * 0.1, 2);
      }
    }
  });

  test("monochrome material (no palette) packs slot 0 and exact roughness", () => {
    const material = makeMaterial({ layers: layersWith(0.42) });
    const mesh: BeadMesh = {
      position: Float32Array.of(0, 0, 0, 0, 0, 0.01),
      normal: Int16Array.of(0, 0, -32767, 0, 0, 32767),
      tangent: Int16Array.of(32767, 0, 0, 32767, 0, 0),
      word: Float32Array.of(packBeadWord(1, 0, 50), packBeadWord(1, 0, 50)),
      index: Uint32Array.of(0, 1, 0),
      tris: 1,
      layerCount: 2,
      layerHeightM: 0.0002,
      vRefMmS: 100,
      bboxM: { min: [0, 0, 0], max: [0.01, 0.01, 0.01] },
    };

    const out = new Uint32Array(2 * 4);
    packPartVertsInto(mesh, material, out);

    expect(unpackSnorm16Lo(out[1])).toBeCloseTo(-1, 4);
    expect((out[1] >>> 16) & 1).toBe(1); // on plate
    expect((out[1] >>> 17) & 7).toBe(0);
    expect(unpackHalfHi(out[3])).toBeCloseTo(0.42, 2);

    expect(unpackSnorm16Lo(out[5])).toBeCloseTo(1, 4);
    expect((out[5] >>> 16) & 1).toBe(0); // off plate
    expect((out[5] >>> 17) & 7).toBe(0);
    expect(unpackHalfHi(out[7])).toBeCloseTo(0.42, 2);
  });

  test("writePartPalette encodes monochrome, up to 8 independent slots, and null part", () => {
    const buf = new Float32Array(MAX_PALETTE_SLOTS * PALETTE_SLOT_FLOATS);

    expect(writePartPalette(undefined, buf, 0)).toBe(0);
    expect(buf[0]).toBeCloseTo(0.5);
    expect(buf[3]).toBeCloseTo(1.5);
    expect(buf[8]).toBeCloseTo(0.5);

    const mono = makeMaterial({
      baseColor: [0.7, 0.2, 0.1],
      ior: 1.52,
      anisotropy: 0.6,
      mottleScale: 300,
      mottleAmp: 0.05,
      subsurface: 0.25,
      plate: { textured: false, rough: 0.22, roughUnresolved: 0.22, grainPerM: 0, bumpDistanceM: 0 },
    });
    buf.fill(0);
    expect(writePartPalette(mono, buf, 0)).toBe(1);
    expect(Array.from(buf.subarray(0, 12))).toEqual([
      Math.fround(0.7), Math.fround(0.2), Math.fround(0.1), Math.fround(1.52),
      Math.fround(0.6), 300, Math.fround(0.05), Math.fround(0.25),
      Math.fround(0.22), 0, 0, 0,
    ]);

    const slots = Array.from({ length: MAX_PALETTE_SLOTS }, (_, i) =>
      makeMaterial({
        baseColor: [0.1 * (i + 1), 0.05 * i, 1 - 0.1 * i],
        ior: 1.4 + i * 0.02,
        anisotropy: i * 0.1,
        mottleScale: 300,
        mottleAmp: 0.01 * i,
        subsurface: 0.05 * i,
        plate: {
          textured: i % 2 === 0,
          rough: 0.2 + 0.05 * i,
          roughUnresolved: 0.2 + 0.05 * i,
          grainPerM: i % 2 === 0 ? 5000 + i * 100 : 0,
          bumpDistanceM: i % 2 === 0 ? 5e-5 : 0,
        },
      }),
    );
    const multi = makeMaterial({ ...slots[0], palette: slots });
    buf.fill(0);
    expect(writePartPalette(multi, buf, 0)).toBe(MAX_PALETTE_SLOTS);
    for (let i = 0; i < MAX_PALETTE_SLOTS; i++) {
      const o = i * PALETTE_SLOT_FLOATS;
      expect(buf[o + 0]).toBeCloseTo(slots[i].baseColor[0], 5);
      expect(buf[o + 1]).toBeCloseTo(slots[i].baseColor[1], 5);
      expect(buf[o + 2]).toBeCloseTo(slots[i].baseColor[2], 5);
      expect(buf[o + 3]).toBeCloseTo(slots[i].ior, 5);
      expect(buf[o + 4]).toBeCloseTo(slots[i].anisotropy, 5);
      expect(buf[o + 5]).toBeCloseTo(slots[i].mottleScale, 5);
      expect(buf[o + 6]).toBeCloseTo(slots[i].mottleAmp, 5);
      expect(buf[o + 7]).toBeCloseTo(slots[i].subsurface, 5);
      expect(buf[o + 8]).toBeCloseTo(slots[i].plate.rough, 5);
      expect(buf[o + 9]).toBe(slots[i].plate.textured ? 1 : 0);
      expect(buf[o + 10]).toBeCloseTo(slots[i].plate.grainPerM, 5);
      expect(buf[o + 11]).toBeCloseTo(slots[i].plate.bumpDistanceM, 6);
    }
  });
});
