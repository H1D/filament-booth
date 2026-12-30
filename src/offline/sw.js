/*
 * The booth's service worker: the booth works offline after one visit.
 *
 * The build (tools/offline/precache.ts) puts two constants in front of this file:
 *   VERSION   a hash of every file the build wrote
 *   PRECACHE  [url, revision] for the files to keep before they are needed: the app, the slicer
 *             engine the page uses (the multithreaded one), Cycles, the colour tables, the studio
 *             light, the denoiser and the sample part. Anything else of the booth's own (the
 *             agent's Python, the single-threaded engine) is kept the first time it is fetched.
 *
 * An update downloads only the files whose revision changed and copies the rest from the version
 * before. Pages are fetched from the network first, so a deploy shows at once when online, and
 * from the cache when offline. Every response it hands out carries the cross-origin isolation
 * headers the slicer's and Cycles' threads need, cached or not.
 *
 * Plain JavaScript, a classic worker script: tests/offline.test.ts runs it against stand-ins.
 */
/* global VERSION, PRECACHE */

const PREFIX = "booth-";
const CACHE = PREFIX + VERSION;
const REVISIONS = "/__booth-revisions__";
const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
const NAVIGATION_TIMEOUT_MS = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(install().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activate().then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  // Only the booth's own files. The OrcaSlicer plugin's server on 127.0.0.1, or any other origin, is the network's.
  if (url.origin !== self.location.origin || url.pathname === "/sw.js") return;
  if (["/receive", "/receive/", "/receive/index.html"].includes(url.pathname)) return;
  event.respondWith(request.mode === "navigate" ? page(request) : file(request));
});

async function install() {
  const cache = await caches.open(CACHE);
  const before = await previousRevisions();
  await Promise.all(PRECACHE.map(async ([url, revision]) => {
    if (before !== null && before.revisions[url] === revision) {
      const kept = await before.cache.match(url, { ignoreVary: true });
      if (kept) return cache.put(url, kept);
    }
    const response = await fetch(new Request(url, { cache: "reload" }));
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`); // install again on the next visit
    await cache.put(url, response);
  }));
  await cache.put(REVISIONS, new Response(JSON.stringify(Object.fromEntries(PRECACHE))));
}

/** The newest earlier version's cache and the revisions it holds, or null. */
async function previousRevisions() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX) && name !== CACHE);
  for (const name of names.reverse()) {
    const cache = await caches.open(name);
    const stored = await cache.match(REVISIONS);
    if (stored) return { cache, revisions: await stored.json() };
  }
  return null;
}

/** Keeps this version and the one before: a tab still open on the old version keeps finding its files. */
async function activate() {
  const names = (await caches.keys()).filter((name) => name.startsWith(PREFIX));
  const keep = new Set([CACHE, ...names.filter((name) => name !== CACHE).slice(-1)]);
  await Promise.all(names.filter((name) => !keep.has(name)).map((name) => caches.delete(name)));
}

/** A page: the network's when it answers soon, else the kept app. The link's hash never reaches either. */
async function page(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response.ok) return isolated(response);
  } catch {
    // offline, or too slow: the kept app below
  } finally {
    clearTimeout(timer);
  }
  const kept = await keptCopy("/index.html");
  return kept ? isolated(kept) : Response.error();
}

/** A file: the kept copy, else the network's, kept for next time. */
async function file(request) {
  const kept = await keptCopy(request);
  if (kept) return isolated(kept);
  const response = await fetch(request);
  if (response.ok && response.type === "basic") {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return isolated(response);
}

/**
 * The kept copy, this version's first: CacheStorage.match looks in the oldest cache first, which
 * after an update is the version before, kept for tabs still open on it. Vary is ignored: copies
 * were fetched without an Origin header, a module script asks with one, and no file varies by it.
 */
async function keptCopy(request) {
  const options = { ignoreSearch: true, ignoreVary: true };
  return (await (await caches.open(CACHE)).match(request, options)) || (await caches.match(request, options));
}

/** The response with the isolation headers, whatever headers it was stored with. */
function isolated(response) {
  if (response.type === "opaque" || response.type === "opaqueredirect" || response.status === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(ISOLATION)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
