import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_FILM_OPTICS } from "../src/document";
import { toneMapFrameParallel, type BandWorker } from "../src/develop";
import { parseAgx, parseManifest, toneMapFrame, toneMapRows, type AgxData, type RadianceFrame } from "../src/film";
import type { ToneMapBand } from "../src/film-worker";

const LUT_DIR = new URL("../public/lut/", import.meta.url);
const manifest = parseManifest(JSON.parse(readFileSync(new URL("manifest.json", LUT_DIR), "utf8")));
const entry = manifest.looks["medium-high-contrast"];
const lut: AgxData = parseAgx(manifest, "medium-high-contrast", readFileSync(new URL(manifest.base.file, LUT_DIR)), entry === null ? null : readFileSync(new URL(entry.file, LUT_DIR)));

// Big enough for the pool (it maps frames of 512 Ki pixels and more on workers).
const W = 1024, H = 512;
const rgba = new Float32Array(W * H * 4);
for (let p = 0; p < W * H; p++) {
  const a = p % 11 === 0 ? 0 : 1;
  rgba[p * 4] = ((p * 7) % 97) / 20 * a;
  rgba[p * 4 + 1] = ((p * 13) % 89) / 25 * a;
  rgba[p * 4 + 2] = ((p * 3) % 83) / 30 * a;
  rgba[p * 4 + 3] = a;
}
const frame: RadianceFrame = { width: W, height: H, samples: 1, rgba };
const optics = { ...DEFAULT_FILM_OPTICS, glare: 0.5, chromatic: 0.4, grain: 0.3 };
const want = toneMapFrame(frame, lut, optics);

/** A worker that runs its bands on this thread, as film-worker.ts would. */
class InThread extends EventTarget implements BandWorker {
  terminated = false;
  postMessage(band: ToneMapBand): void {
    setTimeout(() => {
      toneMapRows(band.frame, band.lut, band.optics, band.prep, band.y0, band.y1, band.out);
      this.dispatchEvent(new MessageEvent("message", { data: { id: band.id } }));
    }, 0);
  }
  terminate(): void { this.terminated = true; }
}

/** A worker whose script never loads: it reports an error and answers nothing. */
class Broken extends EventTarget implements BandWorker {
  constructor() {
    super();
    setTimeout(() => { this.dispatchEvent(new Event("error")); }, 0);
  }
  postMessage(): void {}
  terminate(): void {}
}

describe("toneMapFrameParallel", { timeout: 30_000 }, () => {
  // Node has no Worker; the pool only checks that there is one.
  vi.stubGlobal("Worker", class {});
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  afterEach(() => consoleError.mockClear());

  test("gives toneMapFrame's bytes and closes its workers", async () => {
    const made: InThread[] = [];
    const got = await toneMapFrameParallel(frame, lut, optics, () => { const w = new InThread(); made.push(w); return w; });
    expect(made.length).toBeGreaterThan(1);
    expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
    expect(made.every((w) => w.terminated)).toBe(true);
  });

  test("maps on the page when the workers cannot load, instead of waiting forever", async () => {
    const got = await toneMapFrameParallel(frame, lut, optics, () => new Broken());
    expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
    expect(consoleError).toHaveBeenCalled();
  });

  test("workers that go silent give the frame to the page after the silence, and are closed first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const made: (BandWorker & { terminated: boolean })[] = [];
      const silent = () => {
        const w = Object.assign(new EventTarget(), { terminated: false, postMessage() {}, terminate() { w.terminated = true; } });
        made.push(w);
        return w;
      };
      const pending = toneMapFrameParallel(frame, lut, optics, silent);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(made.some((w) => w.terminated)).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      const got = await pending;
      expect(made.every((w) => w.terminated)).toBe(true);
      expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a slow pool that keeps answering is not timed out: the silence restarts with every band", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Each band takes 20 s: the whole frame takes far more than 30 s, but no silence lasts that long.
      class Slow extends InThread {
        override postMessage(band: ToneMapBand): void {
          setTimeout(() => {
            toneMapRows(band.frame, band.lut, band.optics, band.prep, band.y0, band.y1, band.out);
            this.dispatchEvent(new MessageEvent("message", { data: { id: band.id } }));
          }, 20_000);
        }
      }
      const made: Slow[] = [];
      let done = false;
      const pending = toneMapFrameParallel(frame, lut, optics, () => { const w = new Slow(); made.push(w); return w; }).then((got) => { done = true; return got; });
      for (let i = 0; i < 40 && !done; i++) await vi.advanceTimersByTimeAsync(20_000);
      const got = await pending;
      expect(Buffer.from(got).equals(Buffer.from(want))).toBe(true);
      // The workers did the frame: the page's fallback would have logged.
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test("two at once both finish with the right bytes", async () => {
    const other = { ...optics, glare: 0, grain: 0 };
    const [a, b] = await Promise.all([
      toneMapFrameParallel(frame, lut, optics, () => new InThread()),
      toneMapFrameParallel(frame, lut, other, () => new InThread()),
    ]);
    expect(Buffer.from(a).equals(Buffer.from(want))).toBe(true);
    expect(Buffer.from(b).equals(Buffer.from(toneMapFrame(frame, lut, other)))).toBe(true);
  });
});
