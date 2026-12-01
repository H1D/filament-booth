import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { DEFAULT_SLICE } from "../src/document";
import type { Centreline } from "../src/print";
import { centreline } from "../src/print/centreline";
import { coverFaces, heightOrder } from "../src/print/cover";
import { bands, runCoverBand, runsOf, takeBand, type CoverJob, type SharedRuns } from "../src/print/cover-parallel";
import type { Run } from "../src/print/gcode";

const H = 0.2, W = 0.42;

function run(z: number, pts: readonly number[], feat = "Outer wall"): Run {
  const n = pts.length / 2;
  return { feat, layer: Math.round(z / H) - 1, z, pts: [...pts], w: new Array(n).fill(W), v: new Array(n).fill(60) };
}

/** A printed box: walls in rings of open runs (so there are round ends), skins top and bottom, infill between. */
function box(layers: number): Run[] {
  const runs: Run[] = [];
  for (let k = 0; k < layers; k++) {
    const z = H * (k + 1);
    for (let ring = 0; ring < 4; ring++) {
      // Rings a little closer than a bead's width press on each other's sides.
      const o = ring * W * 0.85, a = 0 + o, b = 12 - o;
      // Two open runs per ring that overlap at both seams, so their round ends are pressed; the seam moves with the layer.
      const s = 1 + (k % 5);
      const feat = ring === 0 ? "Outer wall" : "Inner wall";
      runs.push(run(z, [a + s, a, b, a, b, b, a, b], feat));
      runs.push(run(z, [a + 1, b, a, b, a, a, a + s + 0.4, a], feat));
    }
    const fill = k < 2 || k >= layers - 2 ? "Top surface" : "Sparse infill";
    for (let y = 1.5; y < 10.5; y += k < 2 || k >= layers - 2 ? W : 2) runs.push(run(z, [1.5, y, 10.5, y], fill));
  }
  return runs;
}

/** The parallel driver's split, run on this thread: bands over shared copies, written into one array. */
function banded(cl: Centreline, all: readonly Run[], cuts: readonly [number, number][]): Uint8Array {
  const part = all.filter((r) => r.feat !== null);
  const flat = (xs: readonly number[][]) => Float64Array.from(xs.flat());
  const at = (xs: readonly number[][]) => { const a = new Int32Array(xs.length + 1); xs.forEach((x, k) => { a[k + 1] = a[k] + x.length; }); return a; };
  const runs: SharedRuns = {
    feat: part.map((r) => r.feat as string), z: Float64Array.from(part.map((r) => r.z)),
    ptsAt: at(part.map((r) => r.pts)), pts: flat(part.map((r) => r.pts)), wAt: at(part.map((r) => r.w)), w: flat(part.map((r) => r.w)),
  };
  const order = heightOrder(cl);
  const cover = new Uint8Array(cl.n);
  for (const [from, to] of cuts) runCoverBand({ cl, H, runs, order, from, to, cover });
  return cover;
}

describe("coverFacesParallel's bands", () => {
  const all = box(24);
  const cl = centreline(all.filter((r) => r.feat?.includes("wall")), H, 0);
  const whole = coverFaces(cl, all, H);

  test("the box has covered flats, sides and ends to compare", () => {
    const count = (mask: number) => whole.filter((b) => (b & mask) !== 0).length;
    expect({ flats: count(3) > 0, sides: count(12) > 0, ends: count(16) > 0 }).toEqual({ flats: true, sides: true, ends: true });
  });

  test.each([2, 3, 8])("cut at height changes into %i bands give the whole pass's bits", (n) => {
    expect([...banded(cl, all, bands(cl, heightOrder(cl), n))]).toEqual([...whole]);
  });

  test("cut anywhere, even through a layer, give the whole pass's bits", () => {
    const n = cl.n;
    for (const cuts of [[[0, 7], [7, n]], [[0, Math.floor(n / 3)], [Math.floor(n / 3), Math.floor(n / 2) + 1], [Math.floor(n / 2) + 1, n]]] as [number, number][][]) {
      expect([...banded(cl, all, cuts)]).toEqual([...whole]);
    }
  });

  test("runsOf gives back the runs cover.ts reads", () => {
    const part = all.slice(0, 3);
    const back = runsOf({
      feat: part.map((r) => r.feat as string), z: Float64Array.from(part.map((r) => r.z)),
      ptsAt: Int32Array.from([0, part[0].pts.length, part[0].pts.length + part[1].pts.length, part.reduce((s, r) => s + r.pts.length, 0)]),
      pts: Float64Array.from(part.flatMap((r) => r.pts)),
      wAt: Int32Array.from([0, part[0].w.length, part[0].w.length + part[1].w.length, part.reduce((s, r) => s + r.w.length, 0)]),
      w: Float64Array.from(part.flatMap((r) => r.w)),
    });
    back.forEach((r, k) => {
      expect(r.z).toBe(part[k].z);
      expect([...(r.pts as unknown as Float64Array)]).toEqual(part[k].pts);
      expect([...(r.w as unknown as Float64Array)]).toEqual(part[k].w);
    });
  });

  // The real part when its file is here: the driver itself, on stand-in workers that run here.
  const REF = process.env.BOOTH_REF ?? `${process.env.HOME}/.t3/scratch/lekv2-photoreal-ref`;
  const BSCH04 = `${REF}/bsch04/input/BSCH-04.gcode.3mf`;
  test.skipIf(!existsSync(BSCH04))("on BSCH-04, coverOfToolpathParallel gives coverOfToolpath's bits", async () => {
    const { PrintSession } = await import("../src/print/session");
    const { coverOfToolpath, coverOfToolpathParallel } = await import("../src/print/toolpath");
    const s = new PrintSession();
    const job = { signal: new AbortController().signal, stage: () => {}, checkpoint: async () => {} };
    const file = new File([readFileSync(BSCH04)], "BSCH-04.gcode.3mf");
    await s.open({ kind: "gcode", file, fileHash: "t" }, DEFAULT_SLICE, job);
    const built = Reflect.get(s, "built") as { toolpath: Parameters<typeof coverOfToolpath>[0]; sliced: { layerHeightMm: number } };
    const h = built.sliced.layerHeightMm;
    const want = coverOfToolpath(built.toolpath, h);
    vi.stubGlobal("Worker", class {});
    const made: number[] = [];
    const got = await coverOfToolpathParallel(built.toolpath, h, undefined, () => {
      const w = new EventTarget() as EventTarget & { postMessage(job: CoverJob): void; terminate(): void };
      // A band per turn, so the stand-ins take turns as workers would.
      w.postMessage = (job) => {
        let ran = 0;
        const step = () => {
          const band = takeBand(job);
          if (band === null) {
            made.push(ran);
            w.dispatchEvent(new MessageEvent("message", { data: {} }));
            return;
          }
          runCoverBand(band);
          ran++;
          setTimeout(step, 0);
        };
        setTimeout(step, 0);
      };
      w.terminate = () => {};
      return w;
    });
    vi.unstubAllGlobals();
    // Every worker took bands, and every band was taken once.
    expect(made.length).toBeGreaterThan(1);
    expect(made.every((n) => n > 0)).toBe(true);
    expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
    // The hidden flags from the faces the open's sweep recorded are a second sweep's.
    const { sweep } = await import("../src/print/sweep");
    const cl = (Reflect.get(s, "built") as { centreline: Parameters<typeof sweep>[0] }).centreline;
    const hidden = await s.hidden(job);
    expect(Buffer.from(hidden!).equals(Buffer.from(sweep({ ...cl, cover: want }).hidden!))).toBe(true);
  }, 300_000);
});
