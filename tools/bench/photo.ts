/**
 * photo.ts: how long PHOTO takes, from the press to a developed PNG, on a
 * production build in a hardware-GPU Chromium.
 *
 *   bun tools/bench/photo.ts [--label name] [--cold 3] [--warm 3] [--cold-now 0] [--no-build]
 *                            [--reference file.png] [--part file] [--settle-ms 6000]
 *
 * Builds the app with `vite build` into tools/bench/out/dist (skip with
 * --no-build), serves it with `vite preview` (the same cross-origin isolation
 * headers as production) and drives the real UI with the default document:
 * open the part, wait for it, press PHOTO, wait for Done, Save.
 *
 * Cold: a new browser with a new profile and a new, empty NVIDIA shader cache
 * (__GL_SHADER_DISK_CACHE_PATH), so no compiled shaders, no HTTP cache, no
 * WebGPU device, no BVH, no denoiser weights. Its first photo, pressed
 * --settle-ms after the part is ready, is a cold one. Cold-now: the same, but
 * pressed the moment the part is ready, one photo per browser. Warm: the next
 * photos in the same tab of the same scene, so every cache the app keeps
 * between photos is hot.
 *
 * Long tasks (main-thread stalls of 50 ms or more, from the Long Tasks API) are
 * recorded between the part being ready and the press ("idle", where the app's
 * head start runs) and during each photo.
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
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { build, preview } from "vite";
import { decodePng, compare, type Rgba8 } from "../parity/image";
import { BROWSER, enterGamescope, GPU_FLAGS, HEIGHT, REPO, SCRATCH, WIDTH } from "../e2e/session";

const argv = process.argv.slice(2);
const outcome = await enterGamescope(fileURLToPath(import.meta.url), argv);
if (outcome !== null) process.exit(outcome ? 0 : 1);

const opt = (name: string, fallback: string): string => {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const LABEL = opt("--label", "run");
const COLD = Number(opt("--cold", "3"));
const COLD_NOW = Number(opt("--cold-now", "0"));
const WARM = Number(opt("--warm", "3"));
const SETTLE_MS = Number(opt("--settle-ms", "6000"));
/** Presses wait (up to 5 min) for the 1-minute load average to drop below this; other work on the machine moves every stage. */
const QUIET_LOAD = Number(opt("--quiet-load", "4"));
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

type Kind = "cold" | "cold-now" | "warm";

interface Shot {
  readonly kind: Kind;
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
  /** Longest main-thread task between the part being ready and the press (first photo of a browser only), ms. */
  readonly idleLongestTaskMs: number | null;
  /** Long tasks between ready and the press, summed, ms (first photo of a browser only). */
  readonly idleLongTasksMs: number | null;
  /** Longest main-thread task from the press to Done, ms. */
  readonly photoLongestTaskMs: number;
  /** The machine's 1-minute load average at the press and at Done. */
  readonly load: readonly [number, number];
  /** Highest GPU share another process took during the photo (nvidia-smi), or null where unknown. */
  readonly otherGpuPct: number | null;
  /** No other process took more than 5 % of the GPU during the photo. */
  readonly clean: boolean;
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
    if (button === null || button.disabled || button.getAttribute("aria-disabled") === "true") throw new Error("PHOTO is not pressable");
    if (!Reflect.get(window, "benchKeepMeasures")) performance.clearMeasures();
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
    const t0 = Reflect.get(window, "benchT0") as number;
    for (const m of performance.getEntriesByType("measure")) {
      if (!m.name.startsWith("photo:")) continue;
      // Head-start work that began before the press is labelled so: it did not run inside the photo.
      const name = m.startTime < t0 ? `ahead:${m.name.slice(6)}` : m.name.slice(6);
      stages[name] = (stages[name] ?? 0) + m.duration;
    }
    return { t0, stages };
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

/** GPU utilisation in percent from nvidia-smi, or null where there is none. Our own photo is done when this is read. */
function gpuBusy(): number | null {
  const r = spawnSync("nvidia-smi", ["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"], { encoding: "utf8" });
  const v = Number.parseFloat(r.stdout ?? "");
  return r.status === 0 && Number.isFinite(v) ? v : null;
}

/** Parent pid of `pid` from /proc, or null. */
function parentOf(pid: number): number | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  } catch {
    return null;
  }
}

/** This process, the processes it runs under (gamescope), and every process below it (the browser it launched). */
function ownPids(): Set<number> {
  // Below this process: the browser and its GPU process. Above it, only the direct line (gamescope), not its other children.
  const below = new Set<number>([process.pid]);
  let all: number[] = [];
  try { all = readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number); } catch { /* no /proc */ }
  for (let grew = true; grew;) {
    grew = false;
    for (const p of all) {
      if (below.has(p)) continue;
      const parent = parentOf(p);
      if (parent !== null && below.has(parent)) { below.add(p); grew = true; }
    }
  }
  const own = new Set(below);
  for (let p = parentOf(process.pid); p !== null && p > 1 && !own.has(p); p = parentOf(p)) own.add(p);
  return own;
}

/** The highest GPU share (SM %) any process outside `own` took in one nvidia-smi sample, or null. */
function otherGpuUse(own: ReadonlySet<number>): Promise<number | null> {
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["pmon", "-c", "1", "-s", "u"], { encoding: "utf8", timeout: 5000 }, (error, stdout) => {
      if (error) { resolve(null); return; }
      let worst = 0;
      for (const line of stdout.split("\n")) {
        const f = line.trim().split(/\s+/);
        if (f.length < 5 || f[0].startsWith("#")) continue;
        if (own.has(Number(f[1]))) continue;
        const sm = Number.parseFloat(f[3]);
        if (Number.isFinite(sm)) worst = Math.max(worst, sm);
      }
      resolve(worst);
    });
  });
}

/** Samples otherGpuUse until stopped; resolves with the highest share seen. */
function watchOtherGpu(own: ReadonlySet<number>): { stop: () => Promise<number | null> } {
  let running = true;
  let worst: number | null = null;
  const loop = (async () => {
    while (running) {
      const v = await otherGpuUse(own);
      if (v === null) return;
      worst = Math.max(worst ?? 0, v);
    }
  })();
  return { stop: async () => { running = false; await loop; return worst; } };
}

/**
 * Waits (up to 10 min) for the 1-minute load average to drop below --quiet-load and the GPU to be
 * idle, since other work on the machine moves every stage. Says so when it gives up.
 */
async function quiet(maxMs = 600_000): Promise<void> {
  const by = Date.now() + maxMs;
  const busy = () => loadavg()[0] >= QUIET_LOAD || (gpuBusy() ?? 0) > 15;
  while (busy() && Date.now() < by) await sleep(3000);
  if (busy()) say(`warning: the machine is still busy (load ${loadavg()[0].toFixed(1)}, GPU ${gpuBusy() ?? "?"} %); these numbers are not clean`);
}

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

const plans = [
  ...Array.from({ length: COLD }, () => ({ kind: "cold" as const, settleMs: SETTLE_MS, photos: 1 + WARM })),
  ...Array.from({ length: COLD_NOW }, () => ({ kind: "cold-now" as const, settleMs: 0, photos: 1 })),
];

interface LongTask { readonly start: number; readonly duration: number }
const longTasks = (page: Page) => page.evaluate(() => Reflect.get(window, "benchLongTasks") as { start: number; duration: number }[]);
const longestIn = (tasks: readonly LongTask[], from: number, to: number) =>
  tasks.filter((t) => t.start >= from && t.start < to).reduce((m, t) => Math.max(m, t.duration), 0);
const sumIn = (tasks: readonly LongTask[], from: number, to: number) =>
  tasks.filter((t) => t.start >= from && t.start < to).reduce((m, t) => m + t.duration, 0);

try {
  for (const [b, plan] of plans.entries()) {
    // A new browser each time: Playwright gives it a new, empty profile, so Chromium's shader and HTTP caches are
    // cold, and the NVIDIA driver's own shader cache is pointed at a new empty directory.
    // SCRATCH is only made by enterGamescope, which does nothing off Linux.
    mkdirSync(SCRATCH, { recursive: true });
    const shaderCache = mkdtempSync(join(SCRATCH, "bench-shaders-"));
    const browser = await chromium.launch({
      executablePath: BROWSER, headless: false,
      args: [...GPU_FLAGS, `--window-size=${WIDTH},${HEIGHT}`, ...(process.env.BOOTH_CHROMIUM_FLAGS ?? "").split(" ").filter(Boolean)],
      env: { ...process.env, __GL_SHADER_DISK_CACHE_PATH: shaderCache },
    });
    try {
      const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT - 80 }, acceptDownloads: true });
      await context.addInitScript((keepMeasures: boolean) => {
        const tasks: { start: number; duration: number }[] = [];
        Object.assign(window, { benchLongTasks: tasks, benchKeepMeasures: keepMeasures });
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) tasks.push({ start: e.startTime, duration: e.duration });
        }).observe({ type: "longtask", buffered: true });
      }, argv.includes("--trace-idle"));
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
      await quiet();
      await drop(page, PART);
      await until(`${PART_NAME} ready`, async () => {
        if (await page.locator(".banner").count() > 0) throw new Error(`error banner: ${await page.locator(".banner").innerText()}`);
        return (await page.locator(".statusline .status-main").innerText()) === `${PART_NAME} ready`;
      }, 300_000, 20);
      const readyAt = await page.evaluate(() => performance.now());
      // The preview converges and the part's hidden faces settle before a person would press PHOTO.
      await sleep(plan.settleMs);

      for (let k = 0; k < plan.photos; k++) {
        // The first press's timing from ready is the measurement, so only later presses wait here.
        // Warm presses wait at most 60 s: the engine lets its cache go 2 min after a photo, and then the shot is not warm.
        if (k > 0) await quiet(60_000);
        const loadAtPress = loadavg()[0];
        const gpuWatch = watchOtherGpu(ownPids());
        const { marks, t0, stages } = await photo(page);
        const loadAtDone = loadavg()[0];
        const otherGpuPct = await gpuWatch.stop();
        const at = (state: string) => marks.find((m) => m.state === state)?.t ?? NaN;
        const done = at("Done"), rendering = at("Rendering"), developing = at("Developing");
        const tasks = await longTasks(page);
        if (argv.includes("--trace-idle") && k === 0) {
          // Every idle long task next to the photo:* measures that overlap it, to find who holds the page.
          const measures = await page.evaluate(() => performance.getEntriesByType("measure").filter((m) => m.name.startsWith("photo:")).map((m) => ({ name: m.name, start: m.startTime, end: m.startTime + m.duration })));
          for (const t of tasks.filter((x) => x.start >= readyAt && x.start < t0)) {
            const near = measures.filter((m) => m.start < t.start + t.duration && m.end > t.start).map((m) => m.name.slice(6)).join(", ");
            say(`  idle task at +${Math.round(t.start - readyAt)} ms for ${Math.round(t.duration)} ms; during: ${near || "no photo stage"}`);
          }
        }
        // Only the idle window before the first press needs the head start's measures.
        await page.evaluate(() => { Object.assign(window, { benchKeepMeasures: false }); });
        const headline = await page.locator(".photo-card .readout").first().innerText();
        const hint = (await page.locator(".photo-card .hint").first().innerText()).replace(/\. Saves as .*$/, "");
        const readout = `${headline} (${hint})`;
        const [download] = await Promise.all([page.waitForEvent("download"), page.locator(".photo-card").getByRole("button", { name: "Save" }).click()]);
        const path = join(SHOTS, `b${b}-p${k}.png`);
        await download.saveAs(path);
        const img = decodePng(new Uint8Array(readFileSync(path)));
        reference ??= img;
        const d = compare(img, reference);
        const shot: Shot = {
          kind: k === 0 ? plan.kind : "warm", browser: b, index: k,
          totalMs: done - t0, preparingMs: rendering - t0, renderMs: developing - rendering, developMs: done - developing,
          readout, pixelSha: pixelSha(img), identical: d.psnrDb === Infinity && maxAbsDiff(img, reference) === 0,
          psnrDb: d.psnrDb, maxAbs: maxAbsDiff(img, reference), stages,
          idleLongestTaskMs: k === 0 ? longestIn(tasks, readyAt, t0) : null,
          idleLongTasksMs: k === 0 ? sumIn(tasks, readyAt, t0) : null,
          photoLongestTaskMs: longestIn(tasks, t0, done),
          load: [loadAtPress, loadAtDone],
          // Clean: no other process above 5 % of the GPU, and the CPU was not loaded at the press.
          otherGpuPct, clean: (otherGpuPct ?? 0) <= 5 && loadAtPress < QUIET_LOAD + 2,
        };
        shots.push(shot);
        const stageLine = Object.entries(stages).map(([k, v]) => `${k} ${s2(v)}`).join(", ");
        const idleLine = shot.idleLongestTaskMs === null ? "" : `; idle long tasks: longest ${Math.round(shot.idleLongestTaskMs)} ms, total ${Math.round(shot.idleLongTasksMs ?? 0)} ms`;
        say(`${shot.kind} b${b} p${k}: total ${s2(shot.totalMs)} s = preparing ${s2(shot.preparingMs)} + render ${s2(shot.renderMs)} + develop ${s2(shot.developMs)}; ${readout}; pixels ${shot.pixelSha} ${shot.identical ? "identical" : `DIFFER (PSNR ${shot.psnrDb.toFixed(2)} dB, max ${shot.maxAbs})`}; longest task in photo ${Math.round(shot.photoLongestTaskMs)} ms${idleLine}; load ${shot.load[0].toFixed(1)} to ${shot.load[1].toFixed(1)}${shot.otherGpuPct === null ? "" : `; other GPU use up to ${shot.otherGpuPct} %${shot.clean ? "" : " (NOT CLEAN)"}`}${stageLine ? `\n@   stages: ${stageLine}` : ""}`);
        await page.locator(".photo-card").getByRole("button", { name: /^Close the photo/ }).click().catch(() => {});
        await sleep(1000);
      }
    } finally {
      await browser.close().catch(() => {});
      rmSync(shaderCache, { recursive: true, force: true });
    }
  }
} catch (e) {
  ok = false;
  say(`FAIL: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
} finally {
  await new Promise<void>((resolve) => { server.httpServer.close(() => { resolve(); }); });
}

const summarise = (kind: Kind) => {
  const xs = shots.filter((s) => s.kind === kind);
  const pick = (f: (s: Shot) => number) => ({ median: median(xs.map(f)), min: Math.min(...xs.map(f)), max: Math.max(...xs.map(f)) });
  const names = [...new Set(xs.flatMap((s) => Object.keys(s.stages)))];
  const stages = Object.fromEntries(names.map((n) => [n, median(xs.map((s) => s.stages[n] ?? 0))]));
  const idle = xs.map((s) => s.idleLongestTaskMs).filter((v): v is number => v !== null);
  const clean = xs.filter((s) => s.clean);
  return {
    n: xs.length, total: pick((s) => s.totalMs), preparing: pick((s) => s.preparingMs), render: pick((s) => s.renderMs), develop: pick((s) => s.developMs), stages,
    clean: { n: clean.length, totalMedian: median(clean.map((s) => s.totalMs)) },
    longestIdleTaskMs: idle.length > 0 ? Math.max(...idle) : null, longestPhotoTaskMs: xs.length > 0 ? Math.max(...xs.map((s) => s.photoLongestTaskMs)) : null,
  };
};
const summary = { cold: summarise("cold"), "cold-now": summarise("cold-now"), warm: summarise("warm") };
const allIdentical = shots.every((s) => s.identical);
writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify({ label: LABEL, part: PART_NAME, gpu: gpuName.value, at: new Date().toISOString(), summary, allIdentical, shots }, null, 2));
for (const kind of ["cold", "cold-now", "warm"] as const) {
  const s = summary[kind];
  if (s.n === 0) continue;
  say(`${kind.padEnd(8)} n=${s.n}: total median ${s2(s.total.median)} s (min ${s2(s.total.min)}, max ${s2(s.total.max)}); preparing ${s2(s.preparing.median)}, render ${s2(s.render.median)}, develop ${s2(s.develop.median)}`);
  if (s.clean.n < s.n) say(`         clean shots only (no other GPU work): n=${s.clean.n}, total median ${s2(s.clean.totalMedian)} s`);
  say(`         longest task: ${s.longestIdleTaskMs === null ? "" : `idle ${Math.round(s.longestIdleTaskMs)} ms, `}photo ${Math.round(s.longestPhotoTaskMs ?? 0)} ms`);
  if (Object.keys(s.stages).length > 0) say(`     stage medians: ${Object.entries(s.stages).map(([k, v]) => `${k} ${s2(v)}`).join(", ")}`);
}
say(`pixels: ${allIdentical ? "every photo identical to the reference" : "SOME PHOTOS DIFFER from the reference"}`);
say(`wrote ${join(OUT, `${LABEL}.json`)}`);
if (!allIdentical) say("FAIL: a photo's pixels differ from the reference");
if (ok && shots.length > 0 && allIdentical) say("ok");
else process.exitCode = 1;
