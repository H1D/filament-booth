/**
 * welcome-audit.ts: measures the welcome splash in the built app and scores it out of 10.
 *
 *   bun tools/ui/welcome-audit.ts [label]
 *
 * Builds the app, serves it with `vite preview`, and opens it in headless Chromium at eleven
 * viewports as a new device (navigator.webdriver reads false, storage is empty). Measures:
 *
 *   contrast   WCAG ratio of every text run and of the primary button against the pixels
 *              actually behind it (worst of the 5th and 95th percentile), and the button's
 *              fill against a ring around it.
 *   attention  an Itti-Koch saliency map of the screenshot (intensity, colour opponency and
 *              orientation conspicuity, centre-surround at four scales), each element's share
 *              of it over its tight line boxes, and the first four fixations with object-based
 *              inhibition of return.
 *   a11y       axe-core on the dialog, no focus ring on a pointer load, a visible ring with
 *              3:1 contrast once Tab is pressed, focus kept in the dialog both ways, Escape,
 *              backdrop click.
 *   layout     the button above the fold, no scrolling in the dialog, line lengths and the
 *              last line's length, touch targets, type scale, how much of the photo shows.
 *   behaviour  once per device across a reload, no motion under reduced motion (the
 *              ::backdrop included), time from navigation to the photo painted and the
 *              entrance done (three cold browsers), image bytes, drop feedback, a real
 *              early drop that opens the part once, page errors.
 *
 * Writes screenshots, saliency maps and report.json to tools/ui/out/welcome/<label>/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { build, preview } from "vite";
import { CHROMIUM } from "./harness";

const label = process.argv[2] ?? "current";
const out = join(import.meta.dirname, "out", "welcome", label);
mkdirSync(out, { recursive: true });

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "laptop", width: 1280, height: 720, mobile: false },
  { name: "split", width: 840, height: 700, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
  { name: "small", width: 360, height: 640, mobile: true },
  { name: "landscape", width: 740, height: 360, mobile: true },
  { name: "shortPortrait", width: 360, height: 480, mobile: true },
  { name: "seam", width: 800, height: 512, mobile: false },
  { name: "wedge", width: 560, height: 480, mobile: true },
  { name: "band", width: 800, height: 560, mobile: false },
  { name: "wideShort", width: 1280, height: 480, mobile: false },
] as const;
type Viewport = (typeof VIEWPORTS)[number];

const TEXT = { kicker: ".welcome-kicker", title: ".welcome h1", body: "#welcome-body", file: ".welcome-file" } as const;
const BLOCKS = { photo: ".welcome-photo", cta: ".welcome-cta", file: ".welcome-file", text: ".welcome-text" } as const;
const LINES = { title: ".welcome h1", body: "#welcome-body", kicker: ".welcome-kicker" } as const;
interface Rect { x: number; y: number; width: number; height: number }

const dist = join(tmpdir(), "booth-welcome-audit");
await build({ logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
const server = await preview({ logLevel: "error", build: { outDir: dist }, preview: { port: 0, host: "127.0.0.1" } });
const address = server.httpServer.address();
if (address === null || typeof address === "string") throw new Error("no port");
const origin = `http://127.0.0.1:${address.port}`;
const browser: Browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const axe = readFileSync(join(import.meta.dirname, "../../node_modules/axe-core/axe.min.js"), "utf8");

/** A blank page that decodes PNGs and does the pixel maths. */
const lab = await (await browser.newContext()).newPage();
await lab.setContent("<!doctype html><body></body>");

async function pixels(png: Buffer): Promise<void> {
  await lab.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height);
    const g = c.getContext("2d", { willReadFrequently: true });
    if (g === null) throw new Error("no 2d");
    g.drawImage(img, 0, 0);
    (globalThis as unknown as { shot: ImageData }).shot = g.getImageData(0, 0, img.width, img.height);
  }, png.toString("base64"));
}

/** Relative luminance range (5th and 95th percentile) of the decoded image. */
async function luminanceRange(png: Buffer): Promise<{ lo: number; hi: number }> {
  await pixels(png);
  return lab.evaluate(() => {
    const { data } = (globalThis as unknown as { shot: ImageData }).shot;
    const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    const ls: number[] = [];
    for (let i = 0; i < data.length; i += 4) ls.push(0.2126 * lin(data[i]!) + 0.7152 * lin(data[i + 1]!) + 0.0722 * lin(data[i + 2]!));
    ls.sort((a, b) => a - b);
    return { lo: ls[Math.floor(ls.length * 0.05)]!, hi: ls[Math.floor(ls.length * 0.95)]! };
  });
}

/** Itti-Koch saliency at 1/2 scale. Shares per region (a region is a list of rects) and the first fixations. */
async function saliency(png: Buffer, regions: Record<string, Rect[]>, mapPath: string, sheet: boolean) {
  await pixels(png);
  const result = await lab.evaluate(async ({ regions, sheet }) => {
    const src = (globalThis as unknown as { shot: ImageData }).shot;
    const k = 2;
    const W = Math.floor(src.width / k), H = Math.floor(src.height / k);
    const I = new Float32Array(W * H), RG = new Float32Array(W * H), BY = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
        const i = ((y * k + dy) * src.width + (x * k + dx)) * 4;
        r += src.data[i]!; g += src.data[i + 1]!; b += src.data[i + 2]!;
      }
      r /= k * k * 255; g /= k * k * 255; b /= k * k * 255;
      const j = y * W + x;
      I[j] = (r + g + b) / 3; RG[j] = r - g; BY[j] = b - (r + g) / 2;
    }
    const blur = (a: Float32Array, rad: number): Float32Array => {
      let cur = a;
      for (let pass = 0; pass < 3; pass++) {
        const h = new Float32Array(W * H), v = new Float32Array(W * H);
        for (let y = 0; y < H; y++) {
          let s = 0, n = 0;
          for (let x = -rad; x < W + rad; x++) {
            const add = x + rad, rem = x - rad - 1;
            if (add >= 0 && add < W) { s += cur[y * W + add]!; n++; }
            if (rem >= 0 && rem < W) { s -= cur[y * W + rem]!; n--; }
            if (x >= 0 && x < W) h[y * W + x] = s / n;
          }
        }
        for (let x = 0; x < W; x++) {
          let s = 0, n = 0;
          for (let y = -rad; y < H + rad; y++) {
            const add = y + rad, rem = y - rad - 1;
            if (add >= 0 && add < H) { s += h[add * W + x]!; n++; }
            if (rem >= 0 && rem < H) { s -= h[rem * W + x]!; n--; }
            if (y >= 0 && y < H) v[y * W + x] = s / n;
          }
        }
        cur = v;
      }
      return cur;
    };
    // Itti's N(.): scale to [0, 1], then weight by how much the global peak stands out from the mean.
    const norm = (m: Float32Array): Float32Array => {
      let max = 0, sum = 0;
      for (const v of m) { max = Math.max(max, v); sum += v; }
      if (max === 0) return m;
      const w = (1 - sum / m.length / max) ** 2;
      return m.map((v) => (v / max) * w);
    };
    // Scales follow the screen: the radii are tuned for a 900 px tall desktop and shrink with the short side.
    const f = Math.min(1, Math.min(W, H) / 450);
    const centreSurround = (a: Float32Array): Float32Array => {
      const acc = new Float32Array(W * H);
      for (const [c, s] of [[2, 12], [2, 24], [4, 24], [4, 48]] as const) {
        const bc = blur(a, Math.max(1, Math.round(c * f))), bs = blur(a, Math.max(2, Math.round(s * f)));
        for (let i = 0; i < acc.length; i++) acc[i]! += Math.abs(bc[i]! - bs[i]!);
      }
      return norm(acc);
    };
    // Orientation energy at 0, 45, 90 and 135 degrees on the lightly blurred intensity.
    const Ib = blur(I, 1);
    const at = (x: number, y: number) => Ib[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]!;
    const orient = [new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H), new Float32Array(W * H)];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const j = y * W + x;
      orient[0]![j] = Math.abs(at(x + 1, y) - at(x - 1, y));
      orient[1]![j] = Math.abs(at(x + 1, y + 1) - at(x - 1, y - 1));
      orient[2]![j] = Math.abs(at(x, y + 1) - at(x, y - 1));
      orient[3]![j] = Math.abs(at(x - 1, y + 1) - at(x + 1, y - 1));
    }
    const sumOf = (maps: Float32Array[]) => { const s = new Float32Array(W * H); for (const m of maps) for (let i = 0; i < s.length; i++) s[i]! += m[i]!; return s; };
    const ci = centreSurround(I);
    const cc = norm(sumOf([centreSurround(RG), centreSurround(BY)]));
    const co = norm(sumOf(orient.map((o) => centreSurround(o))));
    const sal = new Float32Array(W * H);
    for (let i = 0; i < sal.length; i++) sal[i] = (ci[i]! + cc[i]! + co[i]!) / 3;
    const smooth = blur(sal, 3);
    let total = 0;
    for (const v of smooth) total += v;
    const inRect = (r: { x: number; y: number; width: number; height: number }, x: number, y: number, pad = 0) =>
      x * k >= r.x - pad && x * k < r.x + r.width + pad && y * k >= r.y - pad && y * k < r.y + r.height + pad;
    const inside = (rs: { x: number; y: number; width: number; height: number }[], x: number, y: number, pad = 0) => rs.some((r) => inRect(r, x, y, pad));
    // A fixation lands within about one degree of its target: 16 CSS px at a desk's viewing distance.
    const slack = 16;
    const shares: Record<string, { share: number; area: number; lift: number }> = {};
    for (const [name, rs] of Object.entries(regions)) {
      let s = 0, a = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(rs, x, y)) { s += smooth[y * W + x]!; a++; }
      const share = s / total, area = a / (W * H);
      shares[name] = { share, area, lift: area > 0 ? share / area : 0 };
    }
    // Winner-take-all with inhibition of return: a disc of 1/6 of the short side, and a fixated
    // control or text block as a whole with a fovea's margin (about 2 degrees, 32 px), which also
    // takes in its centre-surround halo. The photo is a scene the eye roams, so only the disc.
    const fix = Float32Array.from(smooth);
    const ior = Math.round(Math.min(W, H) / 6);
    const fixations: string[] = [];
    const points: [number, number][] = [];
    for (let f = 0; f < 4; f++) {
      let best = -1, bi = 0;
      for (let i = 0; i < fix.length; i++) if (fix[i]! > best) { best = fix[i]!; bi = i; }
      const fx = bi % W, fy = Math.floor(bi / W);
      // The nearest region within the slack; inside several, the smallest (a button over the card, not the card).
      const px = fx * k, py = fy * k;
      const gap = (rs: { x: number; y: number; width: number; height: number }[]) => Math.min(...rs.map((r) =>
        Math.hypot(Math.max(r.x - px, 0, px - (r.x + r.width)), Math.max(r.y - py, 0, py - (r.y + r.height)))));
      const size = (rs: { width: number; height: number }[]) => rs.reduce((t, r) => t + r.width * r.height, 0);
      // On a card the photo counts only inside its frame by 24 px: its edge against the backdrop is an
      // "edge", not a look at the boat. A sheet's photo meets the screen's edge, not a backdrop.
      const inset = sheet ? 0 : 24;
      const core = (regions.photo ?? []).map((r) => ({ x: r.x + inset, y: r.y + inset, width: r.width - 2 * inset, height: r.height - 2 * inset }));
      const targets = Object.entries({ ...regions, photo: core }).filter(([n, rs]) => n !== "dialog" && n !== "text" && rs.length > 0);
      const near = targets.filter(([n, rs]) => (n === "photo" ? gap(rs) === 0 : gap(rs) <= slack))
        .sort(([, a], [, b]) => gap(a) - gap(b) || size(a) - size(b));
      const name = near[0]?.[0] ?? (inside(regions.photo ?? [], fx, fy, slack) ? "edge"
        : inside(regions.dialog ?? [], fx, fy, slack) ? "dialog" : "backdrop");
      fixations.push(name);
      points.push([px, py]);
      const whole = !["photo", "dialog", "backdrop", "text", "edge"].includes(name) ? regions[name] : undefined;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
        if ((x - fx) ** 2 + (y - fy) ** 2 <= ior * ior || (whole !== undefined && inside(whole, x, y, 2 * slack))) fix[y * W + x] = 0;
    }
    let max = 0;
    for (const v of smooth) max = Math.max(max, v);
    const c = new OffscreenCanvas(W, H);
    const g = c.getContext("2d");
    if (g === null) throw new Error("no 2d");
    const img = g.createImageData(W, H);
    for (let i = 0; i < smooth.length; i++) {
      const v = Math.round((smooth[i]! / max) * 255);
      img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return { shares, fixations, points, map: btoa(bin) };
  }, { regions, sheet });
  writeFileSync(mapPath, Buffer.from(result.map, "base64"));
  return { shares: result.shares, fixations: result.fixations, points: result.points };
}

/** Parses any CSS colour the page computes into sRGB by painting it. */
async function rgb(page: Page, css: string): Promise<[number, number, number]> {
  return page.evaluate((css) => {
    const c = new OffscreenCanvas(1, 1).getContext("2d");
    if (c === null) throw new Error("no 2d");
    // Translucent colours are judged as painted, over the panel they sit on.
    c.fillStyle = "oklch(0.2 0.009 255)";
    c.fillRect(0, 0, 1, 1);
    c.fillStyle = css;
    c.fillRect(0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, css);
}
const luminance = ([r, g, b]: [number, number, number]) => {
  const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

async function openFresh(vp: Viewport, reducedMotion = false, settle = true, on: Browser = browser) {
  const context = await on.newContext({
    viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, isMobile: vp.mobile, hasTouch: vp.mobile,
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
  });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    // Time from navigation to the splash being open with its photo decoded.
    const w = window as unknown as { welcomeShownAt?: number };
    // Shown means decoded and painted: decode() resolves, then the next frame is drawn.
    let pending = false;
    const check = () => {
      const img = document.querySelector<HTMLImageElement>("dialog.welcome[open] .welcome-photo img");
      if (pending || w.welcomeShownAt !== undefined || img === null) return;
      pending = true;
      // Shown means the photo decoded and painted and the entrance finished.
      const dialog = img.closest("dialog")!;
      // The entrance's end is read off the animation timeline (the compositor plays it even while the main
      // thread is busy starting the preview), not from its finished promise, which waits for the main thread.
      img.decode()
        .then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
          const painted = performance.now();
          const ends = dialog.getAnimations().map((a) => Number(a.startTime ?? painted) + Number(a.effect?.getComputedTiming().endTime ?? 0));
          (w as { welcomePaintedAt?: number }).welcomePaintedAt = painted;
          w.welcomeShownAt = Math.max(painted, ...ends);
        })), () => { pending = false; });
    };
    // A drop that reaches the window's bubble phase is one the shell would also handle.
    window.addEventListener("drop", () => { (window as unknown as { dropReachedShell?: boolean }).dropReachedShell = true; });
    new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });
    document.addEventListener("load", check, true);
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => { errors.push(e.message); });
  await page.goto(`${origin}/`);
  await page.waitForSelector("dialog.welcome[open]", { timeout: 60_000 });
  await page.waitForFunction(() => (window as unknown as { welcomeShownAt?: number }).welcomeShownAt !== undefined, undefined, { timeout: 60_000 });
  const { shownMs, paintMs } = await page.evaluate(() => {
    const w = window as unknown as { welcomeShownAt: number; welcomePaintedAt: number };
    return { shownMs: w.welcomeShownAt, paintMs: w.welcomePaintedAt };
  });
  if (settle) await page.waitForTimeout(900);
  return { context, page, errors, shownMs, paintMs };
}

/** The element's text as rendered lines: one rect and one character count per line. */
async function lines(page: Page, sel: string): Promise<{ rects: Rect[]; chars: number[] }> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el === null) return { rects: [], chars: [] };
    const rows: { top: number; left: number; right: number; bottom: number; chars: number }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const text = n.textContent ?? "";
      for (let i = 0; i < text.length; i++) {
        const r = document.createRange();
        r.setStart(n, i); r.setEnd(n, i + 1);
        const b = r.getBoundingClientRect();
        if (b.width === 0) continue;
        const row = rows.find((x) => Math.abs(x.top - b.top) < b.height / 2);
        if (row === undefined) rows.push({ top: b.top, left: b.left, right: b.right, bottom: b.bottom, chars: 1 });
        else { row.left = Math.min(row.left, b.left); row.right = Math.max(row.right, b.right); row.bottom = Math.max(row.bottom, b.bottom); row.chars++; }
      }
    }
    rows.sort((a, b) => a.top - b.top);
    return { rects: rows.map((r) => ({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top })), chars: rows.map((r) => r.chars) };
  }, sel);
}

// One throwaway load first, so the first viewport does not pay for a cold browser and GPU process.
await (await openFresh(VIEWPORTS[0])).context.close();

const report: Record<string, unknown> = {};
const scores: Record<string, number[]> = { contrast: [], attention: [], a11y: [], layout: [], behaviour: [] };
const clamp = (v: number) => Math.max(0, Math.min(1, v));

for (const vp of VIEWPORTS) {
  const { context, page, errors } = await openFresh(vp);
  const pointerLoadRing = await page.evaluate(() => {
    const a = document.activeElement;
    return a instanceof HTMLElement && a.matches(":focus-visible") && getComputedStyle(a).outlineStyle !== "none";
  });
  // Headless GPU start-up can hand back one blank frame; a uniform screenshot is retaken.
  let shot = await page.screenshot();
  for (let i = 0; i < 5; i++) {
    const r = await luminanceRange(shot);
    if (r.hi - r.lo > 1e-3) break;
    await page.waitForTimeout(500);
    shot = await page.screenshot();
  }
  writeFileSync(join(out, `${vp.name}.png`), shot);

  const regions: Record<string, Rect[]> = {};
  for (const [name, sel] of Object.entries({ ...BLOCKS, dialog: "dialog.welcome" })) {
    const box = await page.locator(sel).first().boundingBox();
    if (box !== null) regions[name] = [box];
  }
  const lineInfo: Record<string, { rects: Rect[]; chars: number[] }> = {};
  for (const [name, sel] of Object.entries(LINES)) {
    lineInfo[name] = await lines(page, sel);
    regions[name] = lineInfo[name].rects;
  }

  // Contrast: each text run against the worst pixel behind it.
  const contrast: Record<string, { ratio: number; large: boolean }> = {};
  for (const [name, sel] of Object.entries(TEXT)) {
    const el = page.locator(sel).first();
    const style = await el.evaluate((e) => { const s = getComputedStyle(e); return { color: s.color, size: parseFloat(s.fontSize), weight: parseInt(s.fontWeight, 10) }; });
    const fg = luminance(await rgb(page, style.color));
    // Everything the element paints itself goes: its text, its icons and its border. What is left is what the text sits on.
    await el.evaluate((e) => {
      for (const n of [e, ...e.querySelectorAll("*")] as HTMLElement[]) {
        n.style.setProperty("transition", "none", "important");
        n.style.setProperty("color", "transparent", "important");
        n.style.setProperty("text-shadow", "none", "important");
        n.style.setProperty("border-color", "transparent", "important");
      }
    });
    const box = await el.boundingBox();
    if (box === null) continue;
    const bg = await luminanceRange(await page.screenshot({ clip: box }));
    await el.evaluate((e) => {
      for (const n of [e, ...e.querySelectorAll("*")] as HTMLElement[]) for (const p of ["color", "text-shadow", "border-color", "transition"]) n.style.removeProperty(p);
    });
    const large = style.size >= 24 || (style.size >= 18.66 && style.weight >= 700);
    contrast[name] = { ratio: Math.min(ratio(fg, bg.lo), ratio(fg, bg.hi)), large };
  }
  // The primary button: its label on its fill, and its fill against a ring around it.
  const cta = page.locator(".welcome-cta");
  const ctaStyle = await cta.evaluate((e) => { const s = getComputedStyle(e); return { color: s.color, bg: s.backgroundColor }; });
  const ctaFill = luminance(await rgb(page, ctaStyle.bg));
  contrast.ctaLabel = { ratio: ratio(luminance(await rgb(page, ctaStyle.color)), ctaFill), large: false };
  const cb = regions.cta![0]!;
  const ring: { lo: number; hi: number }[] = [];
  for (const clip of [
    { x: cb.x, y: cb.y - 10, width: cb.width, height: 6 }, { x: cb.x, y: cb.y + cb.height + 4, width: cb.width, height: 6 },
    { x: cb.x - 10, y: cb.y, width: 6, height: cb.height }, { x: cb.x + cb.width + 4, y: cb.y, width: 6, height: cb.height },
  ]) {
    if (clip.x < 0 || clip.y < 0 || clip.x + clip.width > vp.width || clip.y + clip.height > vp.height) continue;
    ring.push(await luminanceRange(await page.screenshot({ clip })));
  }
  // The secondary button's boundary against the panel it sits on (WCAG 1.4.11, 3:1).
  const fileBorder = await page.evaluate(() => ({
    border: getComputedStyle(document.querySelector(".welcome-file")!).borderTopColor,
    panel: getComputedStyle(document.querySelector("dialog.welcome")!).backgroundColor,
  }));
  const fileBorderRatio = ratio(luminance(await rgb(page, fileBorder.border)), luminance(await rgb(page, fileBorder.panel)));
  const ctaVsSurround = Math.min(...ring.map((r) => Math.min(ratio(ctaFill, r.lo), ratio(ctaFill, r.hi))));

  const isSheet = await page.evaluate(() => {
    const r = document.querySelector("dialog.welcome")!.getBoundingClientRect();
    return r.width >= innerWidth - 1 && r.height >= innerHeight - 1;
  });
  const sal = await saliency(shot, regions, join(out, `${vp.name}-saliency.png`), isSheet);

  // Layout.
  const layout = await page.evaluate(() => {
    const d = document.querySelector<HTMLDialogElement>("dialog.welcome")!;
    const h1 = document.querySelector<HTMLElement>(".welcome h1")!;
    const body = document.querySelector<HTMLElement>("#welcome-body")!;
    const img = document.querySelector<HTMLImageElement>(".welcome-photo img")!;
    const buttons = [...d.querySelectorAll<HTMLElement>("button")].map((b) => { const r = b.getBoundingClientRect(); return Math.min(r.width, r.height); });
    const cta = document.querySelector<HTMLElement>(".welcome-cta")!.getBoundingClientRect();
    const ir = img.getBoundingClientRect();
    const cover = Math.max(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
    const words = (s: string) => s.trim().split(/\s+/).length;
    return {
      // Overflow anywhere: the dialog scrolling, or the text block spilling out of its row.
      scrolls: d.scrollHeight > d.clientHeight + 1 || (() => { const t = document.querySelector<HTMLElement>(".welcome-text")!; return t.scrollHeight > t.clientHeight + 1; })(),
      clearance: d.getBoundingClientRect().bottom - Math.max(...[...d.querySelectorAll("button")].map((b) => b.getBoundingClientRect().bottom)),
      overlap: (() => {
        const p = document.querySelector(".welcome-photo")!.getBoundingClientRect();
        return [".welcome-kicker", ".welcome h1", "#welcome-body", ".welcome-actions"].some((sel) => {
          const t = document.querySelector(sel)!.getBoundingClientRect();
          return p.left < t.right - 1 && t.left < p.right - 1 && p.top < t.bottom - 1 && t.top < p.bottom - 1;
        });
      })(),
      // Empty space in the text cell: above the kicker and below the last button.
      topGap: document.querySelector(".welcome-kicker")!.getBoundingClientRect().top - document.querySelector(".welcome-text")!.getBoundingClientRect().top,
      sheet: d.getBoundingClientRect().width >= innerWidth - 1 && d.getBoundingClientRect().height >= innerHeight - 1,
      horizontalOverflow: d.scrollWidth > d.clientWidth + 1 || [...d.querySelectorAll("button")].some((b) => b.getBoundingClientRect().right > d.getBoundingClientRect().right - 8),
      ctaAboveFold: cta.bottom <= innerHeight && cta.top >= 0,
      minTarget: Math.min(...buttons),
      typeRatio: parseFloat(getComputedStyle(h1).fontSize) / parseFloat(getComputedStyle(body).fontSize),
      // The visible fraction of the photo's area: object-fit cover crops one axis or the other.
      photoShown: Math.min(1, ir.width / cover / img.naturalWidth) * Math.min(1, ir.height / cover / img.naturalHeight),
      words: words(h1.textContent!) + words(body.textContent!),
      dialogArea: (d.getBoundingClientRect().width * d.getBoundingClientRect().height) / (innerWidth * innerHeight),
    };
  });
  const bodyChars = lineInfo.body!.chars;
  const fullLines = bodyChars.slice(0, -1);
  const lastLine = bodyChars.at(-1) ?? 0;
  const meanLine = fullLines.length > 0 ? fullLines.reduce((a, b) => a + b, 0) / fullLines.length : lastLine;
  const lineOk = Math.max(...bodyChars) <= 75 && Math.min(...(fullLines.length > 0 ? fullLines : bodyChars)) >= (vp.mobile ? 25 : 40);
  const lastLineShare = lastLine / meanLine;

  // Accessibility.
  await page.addScriptTag({ content: axe });
  const violations = await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: unknown[] }[] }> } })
      .axe.run(document.querySelector("dialog.welcome"), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
  });
  // Keyboard: a visible ring with 3:1 against what is around the control, both directions stay inside.
  // The shell must be mounted underneath, or focus would have nowhere to escape to and the test proves nothing.
  await page.waitForSelector(".app .topbar button");
  let ringOk = true, trapped = true, firstTabCta = false;
  const visited = new Set<string>();
  for (const [i, key] of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"].entries()) {
    await page.keyboard.press(key);
    const f = await page.evaluate(() => {
      const a = document.activeElement;
      const inDialog = document.querySelector("dialog.welcome")?.contains(a) === true;
      if (a === null || a === document.body) return { where: "chrome", inDialog: true, ring: true, color: "", cls: "", offset: 0, width: 0 };
      if (!(a instanceof HTMLElement)) return { where: "other", inDialog: false, ring: false, color: "", cls: "", offset: 0, width: 0 };
      const s = getComputedStyle(a);
      return { where: a.className, inDialog, ring: a.matches(":focus-visible") && s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2, color: s.outlineColor, cls: a.className, offset: parseFloat(s.outlineOffset), width: parseFloat(s.outlineWidth) };
    });
    if (i === 0) firstTabCta = f.cls.includes("welcome-cta");
    trapped &&= f.inDialog;
    if (f.where === "chrome") continue;
    visited.add(f.cls);
    if (f.cls.includes("btn")) {
      // WCAG 2.4.13: the ring against what it is drawn on. With an offset of 2 px or more that is the surround,
      // sampled from the screen just outside the ring; touching the control, the fill counts too.
      const fill = await page.evaluate(() => getComputedStyle(document.activeElement!).backgroundColor);
      const ringL = luminance(await rgb(page, f.color));
      const box = await page.evaluate(() => { const r = document.activeElement!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
      // Just outside the ring on all four sides, skipping a side the viewport cuts off.
      const o = f.offset + f.width + 2;
      let vsSurround = Infinity;
      for (const clip of [
        { x: box.x - o - 3, y: box.y + box.height / 2 - 2, width: 3, height: 4 }, { x: box.x + box.width + o, y: box.y + box.height / 2 - 2, width: 3, height: 4 },
        { x: box.x + box.width / 2 - 2, y: box.y - o - 3, width: 4, height: 3 }, { x: box.x + box.width / 2 - 2, y: box.y + box.height + o, width: 4, height: 3 },
      ]) {
        if (clip.x < 0 || clip.y < 0 || clip.x + clip.width > vp.width || clip.y + clip.height > vp.height) continue;
        const around = await luminanceRange(await page.screenshot({ clip }));
        vsSurround = Math.min(vsSurround, ratio(ringL, around.lo), ratio(ringL, around.hi));
      }
      const vsFill = ratio(ringL, luminance(await rgb(page, fill)));
      ringOk &&= f.ring && vsSurround >= 3 && (f.offset >= 2 || vsFill >= 3);
    }
  }
  const reachesBoth = [...visited].some((c) => c.includes("welcome-cta")) && [...visited].some((c) => c.includes("welcome-file"));
  // Drop feedback: a file dragged over the splash shows a target above it.
  const dropFeedback = await page.evaluate(async () => {
    const t = new DataTransfer();
    t.items.add(new File(["x"], "part.stl"));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: t, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    // Shown means visible, covering the middle of the window, and in the open modal (the only thing painted above the backdrop).
    const modal = document.querySelector("dialog.welcome[open]");
    const shown = [...document.querySelectorAll<HTMLElement>(".drop-overlay")].some((o) => {
      const r = o.getBoundingClientRect();
      const m = modal?.getBoundingClientRect();
      return o.checkVisibility() && modal?.contains(o) === true && m !== undefined && r.width * r.height > 0.6 * m.width * m.height;
    });
    window.dispatchEvent(new DragEvent("dragleave", { dataTransfer: t, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    return shown;
  });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  const escCloses = await page.evaluate(() => document.querySelector("dialog.welcome[open]") === null);
  const remembered = await page.evaluate(() => localStorage.getItem("booth.welcomed") === "1");
  await page.reload();
  await page.waitForSelector(".app");
  await page.waitForTimeout(800);
  const onceOnly = await page.evaluate(() => document.querySelector("dialog.welcome") === null);
  // The booth behind it: the top bar fits the window, also with the agent badge in it (a stand-in with the
  // badge's own markup, since turning the agent on needs a bridge).
  const topBarFits = await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".topbar")!;
    const fits = () => bar.scrollWidth <= bar.clientWidth + 1 && [...bar.children].every((c) => c.getBoundingClientRect().right <= innerWidth + 0.5);
    const without = fits();
    const badge = document.createElement("button");
    badge.className = "btn agent-badge";
    badge.innerHTML = '<span class="dot" aria-hidden="true"></span><span class="agent-badge-label">Agent connected</span>';
    bar.querySelector(".photo")!.before(badge);
    const withBadge = fits();
    badge.remove();
    return without && withBadge;
  });
  await context.close();

  // A real drop the moment the splash is up: it must open the part, close the splash, and stop
  // there (the shell's handler never sees it, so the part is not opened twice).
  const dc = await openFresh(vp, false, false);
  const dropOpens = await dc.page.evaluate(async () => {
    const t = new DataTransfer();
    const stl = new Uint8Array(84 + 50);
    const v = new DataView(stl.buffer);
    v.setUint32(80, 1, true);
    [[0, 0, 0], [0.02, 0, 0], [0, 0.02, 0.01]].forEach((p, i) => p.forEach((c, j) => { v.setFloat32(84 + 12 + i * 12 + j * 4, c, true); }));
    t.items.add(new File([stl], "drop-test.stl"));
    // On an element, as a real drop is: the window's capture phase runs first, its bubble phase last.
    for (const type of ["dragenter", "dragover", "drop"]) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: t, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 300));
    return document.querySelector("dialog.welcome[open]") === null && document.querySelector(".drop-overlay") === null
      && (window as unknown as { dropReachedShell?: boolean }).dropReachedShell !== true;
  });
  await dc.page.waitForSelector(".statusline");
  // The booth took the part when the status line leaves "No part open" (loading, ready, or the slicer's verdict on it).
  const dropOpened = dropOpens && await dc.page.waitForFunction(() => {
    const t = document.querySelector(".status-main")?.textContent ?? "";
    return t !== "" && t !== "No part open";
  }, undefined, { timeout: 15_000 }).then(() => true, () => false);
  await dc.context.close();

  // Backdrop click, on a fresh device. A full-screen sheet has no backdrop to click.
  const bc = await openFresh(vp);
  const sheet = await bc.page.evaluate(() => {
    const r = document.querySelector("dialog.welcome")!.getBoundingClientRect();
    return r.width >= innerWidth - 1 && r.height >= innerHeight - 1;
  });
  let backdropCloses = sheet;
  if (!sheet) {
    // A selection dragged from the card out onto the backdrop must not close it; a click on the backdrop must.
    const body = (await bc.page.locator("#welcome-body").boundingBox())!;
    await bc.page.mouse.move(body.x + 4, body.y + 4);
    await bc.page.mouse.down();
    await bc.page.mouse.move(4, 4, { steps: 4 });
    await bc.page.mouse.up();
    await bc.page.waitForTimeout(200);
    const survivesDrag = await bc.page.evaluate(() => document.querySelector("dialog.welcome[open]") !== null);
    await bc.page.mouse.click(4, 4);
    await bc.page.waitForTimeout(400);
    backdropCloses = survivesDrag && await bc.page.evaluate(() => document.querySelector("dialog.welcome[open]") === null);
  }
  await bc.context.close();

  const rm = await openFresh(vp, true);
  const motion = await rm.page.evaluate(() => {
    const ms = (v: string) => Math.max(...v.split(",").map((x) => parseFloat(x) * (x.trim().endsWith("ms") ? 1 : 1000)));
    const d = document.querySelector("dialog.welcome")!;
    const a = getComputedStyle(d), b = getComputedStyle(d, "::backdrop");
    return Math.max(ms(a.animationDuration), ms(a.transitionDuration), ms(b.animationDuration), ms(b.transitionDuration));
  });
  const bytes = await rm.page.evaluate(() => performance.getEntriesByType("resource")
    .filter((e) => /welcome.*\.(avif|webp|jpg)/.test(e.name))
    .reduce((s, e) => s + ((e as PerformanceResourceTiming).encodedBodySize || 0), 0));
  // The main way out: "Enter the booth" closes the splash and the device remembers it.
  await rm.page.click(".welcome-cta");
  await rm.page.waitForTimeout(200);
  const ctaCloses = await rm.page.evaluate(() => document.querySelector("dialog.welcome[open]") === null && localStorage.getItem("booth.welcomed") === "1");
  await rm.context.close();
  // Timing: three cold loads, each in a browser of its own. Loads in the shared browser above queue behind the
  // GPU process's backlog from earlier pages (seconds under SwiftShader), which no visitor's first load has.
  // The score uses the photo's first paint; the entrance's end (a deliberate 220-320 ms) is reported beside it.
  const shownSamples: number[] = [], entranceDone: number[] = [];
  for (let i = 0; i < 3; i++) {
    const cold = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
    const load = await openFresh(vp, false, false, cold);
    shownSamples.push(load.paintMs);
    entranceDone.push(load.shownMs);
    await cold.close();
  }
  const shownByLoad = { coldPaint: [...shownSamples], coldEntranceDone: entranceDone };
  shownSamples.sort((a, b) => a - b);
  const shownMedian = shownSamples[1]!;
  const shownWorst = shownSamples.at(-1)!;

  // Scoring, each 0..1.
  const textScores = Object.entries(contrast).filter(([n]) => n !== "ctaLabel").map(([, c]) => clamp((c.ratio - 3) / ((c.large ? 4.5 : 7) - 3)));
  const sContrast = Math.min(...textScores) * 0.55 + clamp((contrast.ctaLabel!.ratio - 3) / 4) * 0.15 +
    clamp((ctaVsSurround - 1.5) / 1.5) * 0.15 + clamp((fileBorderRatio - 1.5) / 1.5) * 0.15;
  const s = sal.shares;
  // Lifts within the text pane: an element's share of the pane's saliency over its share of the pane's area.
  // Against the whole viewport a lift rewards empty backdrop on a desktop and punishes full-width controls on a
  // phone; against the whole card it is diluted by the photo, which is meant to be salient.
  const inCard = (n: string) => { const d = s.text!, e = s[n]; return e === undefined || d.share === 0 ? 0 : (e.share / d.share) / (e.area / d.area); };
  const ctaLift = inCard("cta"), titleLift = inCard("title"), fileLift = inCard("file"), bodyLift = inCard("body");
  const firstThree = sal.fixations.slice(0, 3);
  const sAttention =
    clamp((ctaLift - 1) / 1) * 0.2 +
    clamp((titleLift - 1) / 1) * 0.2 +
    (ctaLift >= fileLift * 1.5 ? 1 : ctaLift / Math.max(0.01, fileLift * 1.5)) * 0.1 +
    (titleLift >= bodyLift ? 1 : titleLift / Math.max(0.01, bodyLift)) * 0.1 +
    // The headline unread costs most; the photo and the button are found almost anyway.
    (firstThree.includes("title") ? 0.12 : 0) + (firstThree.includes("photo") ? 0.065 : 0) + (firstThree.includes("cta") ? 0.065 : 0) +
    (sal.fixations.every((f) => f !== "backdrop" && f !== "edge") ? 1 : 0) * 0.05 +
    clamp((layout.typeRatio - 1.4) / 0.6) * 0.1;
  const weight: Record<string, number> = { critical: 0.5, serious: 0.35, moderate: 0.15, minor: 0.05 };
  const sA11y = clamp(1 - violations.reduce((t, v) => t + (weight[v.impact] ?? 0.1), 0)) * 0.5 +
    (pointerLoadRing ? 0 : 0.1) + (ringOk ? 0.1 : 0) + (trapped && reachesBoth && firstTabCta ? 0.1 : 0) + (escCloses ? 0.1 : 0) + (backdropCloses ? 0.1 : 0);
  const sLayout =
    (layout.ctaAboveFold ? 0.2 : 0) + (!layout.scrolls && !layout.overlap && !layout.horizontalOverflow && layout.clearance >= 16 ? 0.1 : 0) +
    // A sheet's words should not float: no empty band in the text cell taller than a tenth of the screen.
    (!layout.sheet || Math.max(layout.topGap, layout.clearance) <= Math.max(48, 0.1 * vp.height) ? 0.05 : 0) +
    (lineOk ? 0.1 : 0.03) + clamp((lastLineShare - 0.2) / 0.3) * 0.1 +
    clamp((layout.minTarget - 32) / 12) * 0.1 +
    clamp((layout.photoShown - 0.3) / 0.3) * 0.15 +
    (layout.words <= 40 ? 0.05 : 0.02) + (topBarFits ? 0.05 : 0) +
    (vp.mobile || (layout.dialogArea >= 0.3 && layout.dialogArea <= 0.6) ? 0.1 : 0.04);
  const sBehaviour =
    (remembered && onceOnly ? 0.3 : 0) + (motion <= 1 ? 0.15 : 0) + (ctaCloses ? 0.05 : 0) +
    clamp((150_000 - bytes) / 100_000) * 0.1 + clamp((1500 - shownMedian) / 1200) * 0.15 + clamp((2500 - shownWorst) / 1500) * 0.05 +
    (dropFeedback ? 0.05 : 0) + (dropOpened ? 0.05 : 0) + (errors.length === 0 ? 0.1 : 0);

  scores.contrast!.push(sContrast); scores.attention!.push(sAttention); scores.a11y!.push(sA11y);
  scores.layout!.push(sLayout); scores.behaviour!.push(sBehaviour);
  report[vp.name] = {
    contrast, ctaVsSurround, saliency: sal, layout: { ...layout, bodyLineChars: bodyChars, lineOk, lastLineShare },
    violations, pointerLoadRing, ringOk, trapped, reachesBoth, firstTabCta, escCloses, backdropCloses, remembered, onceOnly, dropFeedback, dropOpened, ctaCloses, topBarFits, fileBorderRatio,
    reducedMotionMs: motion, imageBytes: bytes, shownMs: shownMedian, shownWorst, shownByLoad, errors, cardLift: { cta: ctaLift, title: titleLift, file: fileLift, body: bodyLift },
    scores: { contrast: sContrast, attention: sAttention, a11y: sA11y, layout: sLayout, behaviour: sBehaviour },
  };
}

const W = { contrast: 0.25, attention: 0.25, a11y: 0.2, layout: 0.2, behaviour: 0.1 };
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
// A category counts as its mean, but no more than 0.05 above its worst viewport.
const total = 10 * Object.entries(W).reduce((t, [k, w]) => t + w * Math.min(avg(scores[k]!), Math.min(...scores[k]!) + 0.05), 0);
// The same capped value that enters the score.
report.categories = Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, +(10 * Math.min(avg(v), Math.min(...v) + 0.05)).toFixed(2)]));
report.score = +total.toFixed(2);
// What a visitor at the weakest viewport gets: each category at its worst, no allowance.
report.worstViewportScore = +(10 * Object.entries(W).reduce((t, [k, w]) => t + w * Math.min(...scores[k]!), 0)).toFixed(2);
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ label, score: report.score, worstViewportScore: report.worstViewportScore, categories: report.categories }));
for (const vp of VIEWPORTS) {
  const r = report[vp.name] as {
    contrast: Record<string, { ratio: number }>; saliency: { fixations: string[]; shares: Record<string, { lift: number }> };
    layout: Record<string, unknown>; violations: unknown[]; ctaVsSurround: number; scores: Record<string, number>; shownMs: number;
    pointerLoadRing: boolean; ringOk: boolean; trapped: boolean; reachesBoth: boolean; backdropCloses: boolean; dropFeedback: boolean; dropOpened: boolean; reducedMotionMs: number;
  };
  console.log(vp.name, JSON.stringify({
    scores: Object.fromEntries(Object.entries(r.scores).map(([k, v]) => [k, +(10 * v).toFixed(2)])),
    minContrast: +Math.min(...Object.values(r.contrast).map((c) => c.ratio)).toFixed(2), ctaVsSurround: +r.ctaVsSurround.toFixed(2),
    fixations: r.saliency.fixations,
    lift: Object.fromEntries(Object.entries(r.saliency.shares).map(([k, v]) => [k, +v.lift.toFixed(2)])),
    layout: r.layout, violations: r.violations, shownMs: Math.round(r.shownMs),
    flags: { pointerLoadRing: r.pointerLoadRing, ringOk: r.ringOk, trapped: r.trapped, reachesBoth: r.reachesBoth, backdrop: r.backdropCloses, drop: r.dropFeedback, dropOpened: r.dropOpened, motionMs: r.reducedMotionMs },
  }));
}
await browser.close();
await new Promise<void>((resolve) => { server.httpServer.close(() => { resolve(); }); });
