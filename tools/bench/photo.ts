/**
 * photo.ts: how long PHOTO takes, from the press to a developed PNG, on a
 * production build in a hardware-GPU Chromium.
 *
 *   bun tools/bench/photo.ts [--label name] [--cold 3] [--warm 3] [--no-build]
 *                            [--reference file.png] [--part file] [--settle-ms 6000]
 *
 * Builds the app with `vite build` into tools/bench/out/dist (skip with
 * --no-build), serves it with `vite preview` (the same cross-origin isolation
 * headers as production) and drives the real UI with the default document:
 * open the part, wait for it, press PHOTO, wait for Done, Save.
 *
 * Cold: a new browser with a new profile, so no shader cache, no HTTP cache,
 * no WebGPU device, no BVH, no denoiser weights. Its first photo is a cold one.
 * Warm: the next photos in the same tab of the same scene, so every cache the
 * app keeps between photos is hot.
 *
 * Phases come from the photo card's state label, timed in the page by a
 * MutationObserver: press to Rendering (preparing), Rendering to Developing
 * (render: BVH, upload, sampling, readback), Developing to Done (denoise, tone
 * map, PNG encode). Every photo's pixels are compared with --reference (or with
 * the first photo of this run), so a change that alters the image shows up.
 *
 * Writes tools/bench/out/<label>.json and the photos to tools/bench/out/<label>/.
 * The real part comes from $BOOTH_REF, else ~/.t3/scratch/lekv2-photoreal-ref.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { build, preview } from "vite";
import { decodePng, compare, type Rgba8 } from "../parity/image";
import { enterGamescope, GPU_FLAGS, HEIGHT, REPO, WIDTH } from "../e2e/session";

const argv = process.argv.slice(2);
const outcome = await enterGamescope(fileURLToPath(import.meta.url), argv);
if (outcome !== null) process.exit(outcome ? 0 : 1);

const opt = (name: string, fallback: string): string => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const LABEL = opt("--label", "run");
const COLD = Number(opt("--cold", "3"));
const WARM = Number(opt("--warm", "3"));
const SETTLE_MS = Number(opt("--settle-ms", "6000"));
const REF = process.env.BOOTH_REF ?? `${process.env.HOME}/.t3/scratch/lekv2-photoreal-ref`;
const PART = opt("--part", join(REF, "bsch04/input/BSCH-04.gcode.3mf"));
const PART_NAME = PART.split("/").at(-1) ?? PART;
const OUT = join(import.meta.dirname, "out");
const DIST = join(OUT, "dist");
const SHOTS = join(OUT, LABEL);
mkdirSync(SHOTS, { recursive: true });

const say = (line: string) => console.log(`@ ${line}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const s2 = (ms: number) => (ms / 1000).toFixed(2);

async function until<T>(what: string, probe: () => Promise<T | null | false>, ms: number, every = 100): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== false) return value;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(every);
  }
}

interface Shot {
  readonly kind: "cold" | "warm";
  readonly browser: number;
  readonly index: number;
  readonly totalMs: number;
  readonly preparingMs: number;
  readonly renderMs: number;
  readonly developMs: number;
  readonly readout: string;
  readonly pixelSha: string;
  readonly identical: boolean;
  readonly psnrDb: number;
  readonly maxAbs: number;
  /** The app's own photo:<stage> User Timing measures, in ms, summed per stage. */
  readonly stages: Record<string, number>;
}

/** Drops a real file on the window the way a desktop drag does. */
async function drop(page: Page, path: string): Promise<void> {
  await page.evaluate(() => {
    document.body.append(Object.assign(document.createElement("input"), { type: "file", id: "bench-files", hidden: true }));
  });
  await page.setInputFiles("#bench-files", [path]);
  await page.evaluate(() => {
    const input = document.getElementById("bench-files");
    if (!(input instanceof HTMLInputElement)) throw new Error("no #bench-files");
    const transfer = new DataTransfer();
    for (const f of input.files ?? []) transfer.items.add(f);
    for (const type of ["dragenter", "dragover", "drop"]) {
      window.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }
    input.remove();
  });
}

/** Presses PHOTO and times its phases in the page. */
async function photo(page: Page): Promise<{ marks: { state: string; t: number }[]; t0: number; stages: Record<string, number> }> {
  await page.evaluate(() => {
    const el = () => document.querySelector(".photo-card .state")?.textContent ?? "";
    const marks: { state: string; t: number }[] = [];
    let last = el();
    const observer = new MutationObserver(() => {
      const s = el();
      if (s !== last) {
        last = s;
        marks.push({ state: s, t: performance.now() });
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    const button = document.querySelector<HTMLButtonElement>(".topbar .photo");
    if (button === null || button.disabled) throw new Error("PHOTO is not pressable");
    performance.clearMeasures();
    Object.assign(window, { benchMarks: marks, benchObserver: observer, benchT0: performance.now() });
    button.click();
  });
  const marks = await until("the photo to finish", async () => {
    const m = await page.evaluate(() => Reflect.get(window, "benchMarks") as { state: string; t: number }[]);
    const end = m.at(-1)?.state;
    if (end === "Failed" || end === "Cancelled") throw new Error(`photo ${end}: ${await page.locator(".photo-card").innerText()}`);
    return end === "Done" ? m : null;
  }, 900_000, 50);
  const { t0, stages } = await page.evaluate(() => {
    (Reflect.get(window, "benchObserver") as MutationObserver).disconnect();
    const stages: Record<string, number> = {};
    for (const m of performance.getEntriesByType("measure")) {
      if (m.name.startsWith("photo:")) stages[m.name.slice(6)] = (stages[m.name.slice(6)] ?? 0) + m.duration;
    }
    return { t0: Reflect.get(window, "benchT0") as number, stages };
  });
  return { marks, t0, stages };
}

const pixelSha = (img: Rgba8) => createHash("sha256").update(img.data).digest("hex").slice(0, 16);

function maxAbsDiff(a: Rgba8, b: Rgba8): number {
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
  return worst;
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? NaN : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

let ok = true;
const shots: Shot[] = [];
let reference: Rgba8 | null = argv.includes("--reference") ? decodePng(new Uint8Array(readFileSync(opt("--reference", "")))) : null;

if (!argv.includes("--no-build")) {
  const t = Date.now();
  await build({ root: REPO, logLevel: "warn", build: { outDir: DIST, emptyOutDir: true } });
  say(`built in ${s2(Date.now() - t)} s`);
}
const server = await preview({ root: REPO, logLevel: "error", build: { outDir: DIST }, preview: { port: 0, host: "127.0.0.1", strictPort: false } });
const address = server.httpServer.address();
if (address === null || typeof address === "string") throw new Error("the preview server has no port");
const origin = `http://127.0.0.1:${address.port}`;
const gpuName = { value: "?" };

try {
  for (let b = 0; b < COLD; b++) {
    // A new browser each time: Playwright gives it a new, empty profile, so the GPU shader cache and HTTP cache are cold.
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium", headless: false,
      args: [...GPU_FLAGS, `--window-size=${WIDTH},${HEIGHT}`, ...(process.env.BOOTH_CHROMIUM_FLAGS ?? "").split(" ").filter(Boolean)],
    });
    try {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT - 80 }, acceptDownloads: true });
      const page = await context.newPage();
      page.on("pageerror", (e) => { say(`page error: ${e.message}`); });
      page.on("console", (m) => { if (m.type() === "error") say(`console error: ${m.text().slice(0, 300)}`); });
      await page.goto(origin);
      await page.waitForSelector(".app");
      if (b === 0) {
        gpuName.value = await page.evaluate(async () => {
          const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
          const info = adapter?.info;
          return info ? `${info.vendor} ${info.architecture} ${info.description}`.trim() : "no adapter";
        });
        say(`adapter: ${gpuName.value}`);
      }
      await drop(page, PART);
      await until(`${PART_NAME} ready`, async () => {
        if (await page.locator(".banner").count() > 0) throw new Error(`error banner: ${await page.locator(".banner").innerText()}`);
        return (await page.locator(".statusline .status-main").innerText()) === `${PART_NAME} ready`;
      }, 300_000);
      // The preview converges and the part's hidden faces settle before a person would press PHOTO.
      await sleep(SETTLE_MS);

      for (let k = 0; k <= WARM; k++) {
        const { marks, t0, stages } = await photo(page);
        const at = (state: string) => marks.find((m) => m.state === state)?.t ?? NaN;
        const done = at("Done"), rendering = at("Rendering"), developing = at("Developing");
        const readout = await page.locator(".photo-card .readout").first().innerText();
        const [download] = await Promise.all([page.waitForEvent("download"), page.locator(".photo-card").getByRole("button", { name: "Save" }).click()]);
        const path = join(SHOTS, `b${b}-p${k}.png`);
        await download.saveAs(path);
        const img = decodePng(new Uint8Array(readFileSync(path)));
        reference ??= img;
        const d = compare(img, reference);
        const shot: Shot = {
          kind: k === 0 ? "cold" : "warm", browser: b, index: k,
          totalMs: done - t0, preparingMs: rendering - t0, renderMs: developing - rendering, developMs: done - developing,
          readout, pixelSha: pixelSha(img), identical: d.psnrDb === Infinity && maxAbsDiff(img, reference) === 0,
          psnrDb: d.psnrDb, maxAbs: maxAbsDiff(img, reference), stages,
        };
        shots.push(shot);
        const stageLine = Object.entries(stages).map(([k, v]) => `${k} ${s2(v)}`).join(", ");
        say(`${shot.kind} b${b} p${k}: total ${s2(shot.totalMs)} s = preparing ${s2(shot.preparingMs)} + render ${s2(shot.renderMs)} + develop ${s2(shot.developMs)}; ${readout}; pixels ${shot.pixelSha} ${shot.identical ? "identical" : `DIFFER (PSNR ${shot.psnrDb.toFixed(2)} dB, max ${shot.maxAbs})`}${stageLine ? `\n@   stages: ${stageLine}` : ""}`);
        await page.getByRole("button", { name: "Close the photo card" }).click().catch(() => {});
        await sleep(1000);
      }
    } finally {
      await browser.close().catch(() => {});
    }
  }
} catch (e) {
  ok = false;
  say(`FAIL: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await new Promise<void>((resolve) => { server.httpServer.close(() => { resolve(); }); });
}

const summarise = (kind: Shot["kind"]) => {
  const xs = shots.filter((s) => s.kind === kind);
  const pick = (f: (s: Shot) => number) => ({ median: median(xs.map(f)), min: Math.min(...xs.map(f)), max: Math.max(...xs.map(f)) });
  const names = [...new Set(xs.flatMap((s) => Object.keys(s.stages)))];
  const stages = Object.fromEntries(names.map((n) => [n, median(xs.map((s) => s.stages[n] ?? 0))]));
  return { n: xs.length, total: pick((s) => s.totalMs), preparing: pick((s) => s.preparingMs), render: pick((s) => s.renderMs), develop: pick((s) => s.developMs), stages };
};
const summary = { cold: summarise("cold"), warm: summarise("warm") };
const allIdentical = shots.every((s) => s.identical);
writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify({ label: LABEL, part: PART_NAME, gpu: gpuName.value, at: new Date().toISOString(), summary, allIdentical, shots }, null, 2));
for (const kind of ["cold", "warm"] as const) {
  const s = summary[kind];
  say(`${kind.padEnd(4)} n=${s.n}: total median ${s2(s.total.median)} s (min ${s2(s.total.min)}, max ${s2(s.total.max)}); preparing ${s2(s.preparing.median)}, render ${s2(s.render.median)}, develop ${s2(s.develop.median)}`);
  if (Object.keys(s.stages).length > 0) say(`     stage medians: ${Object.entries(s.stages).map(([k, v]) => `${k} ${s2(v)}`).join(", ")}`);
}
say(`pixels: ${allIdentical ? "every photo identical to the reference" : "SOME PHOTOS DIFFER from the reference"}`);
say(`wrote ${join(OUT, `${LABEL}.json`)}`);
if (ok && shots.length > 0) say("ok");
