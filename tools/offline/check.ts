/**
 * check.ts: the built booth works offline. Builds nothing itself: run `bun run build` first.
 *
 *   bun run offline:check
 *
 * Serves dist/ with the production isolation headers, opens it once in Chromium so the service
 * worker installs, cuts the network, reloads, and slices the sample part. Prints `@ ok` and exits 0
 * when the page is controlled by the worker, cross-origin isolated, and the slice finishes.
 */
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const REPO = join(import.meta.dirname, "../..");
const BROWSER = process.env.BOOTH_CHROMIUM ?? (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium");

const server = await preview({ root: REPO, logLevel: "error", preview: { port: 0, host: "127.0.0.1" } });
const address = server.httpServer.address();
if (address === null || typeof address === "string") throw new Error("the preview server has no port");
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ executablePath: BROWSER });
let ok = false;
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${origin}/?nowelcome`);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const kept = await page.evaluate(async () => {
    const names = await caches.keys();
    return names.length === 0 ? 0 : (await (await caches.open(names.at(-1)!)).keys()).length;
  });
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator('input[type=file]').first().waitFor({ state: "attached", timeout: 30_000 });
  const state = await page.evaluate(() => ({ controlled: navigator.serviceWorker.controller !== null, isolated: crossOriginIsolated }));
  await page.locator('input[type=file]').first().setInputFiles(join(REPO, "public/samples/twist.stl"));
  let sliced = false;
  for (let i = 0; i < 120 && !sliced; i++) {
    sliced = /twist(\.stl)? ready/i.test(await page.locator("body").innerText());
    if (!sliced) await page.waitForTimeout(1000);
  }
  console.log(JSON.stringify({ kept, ...state, sliced }));
  ok = kept > 0 && state.controlled && state.isolated && sliced;
} finally {
  await browser.close();
  await new Promise<void>((resolve) => { server.httpServer.close(() => resolve()); });
}
console.log(ok ? "@ ok" : "@ failed");
process.exit(ok ? 0 : 1);
