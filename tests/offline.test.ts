// The offline booth: the build's precache list (tools/offline/precache.ts) and the service worker
// (src/offline/sw.js), run against stand-ins for the browser's caches and network.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { precacheOf, serviceWorkerSource, type Precache } from "../tools/offline/precache";

const SW = readFileSync(join(__dirname, "../src/offline/sw.js"), "utf8");
const ORIGIN = "https://booth.test";

/** A tiny CacheStorage: caches in creation order, entries by URL, Vary honoured unless ignored. */
class FakeCache {
  readonly entries = new Map<string, { response: Response; vary: string | null; origin: string | null }>();
  async match(req: RequestInfo, opts: { ignoreVary?: boolean } = {}): Promise<Response | undefined> {
    const request = typeof req === "string" ? new Request(new URL(req, ORIGIN)) : req;
    const hit = this.entries.get(new URL(request.url).pathname);
    if (!hit) return undefined;
    if (!opts.ignoreVary && hit.vary === "Origin" && request.headers.get("Origin") !== hit.origin) return undefined;
    return hit.response.clone();
  }
  async put(req: RequestInfo, response: Response): Promise<void> {
    const request = typeof req === "string" ? new Request(new URL(req, ORIGIN)) : req;
    this.entries.set(new URL(request.url).pathname, { response: response.clone(), vary: response.headers.get("Vary"), origin: null });
  }
}

class FakeCaches {
  readonly stores = new Map<string, FakeCache>();
  async keys(): Promise<string[]> { return [...this.stores.keys()]; }
  async open(name: string): Promise<FakeCache> {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name)!;
  }
  async delete(name: string): Promise<boolean> { return this.stores.delete(name); }
  /** Oldest cache first, as the browser's CacheStorage.match goes. */
  async match(req: RequestInfo, opts?: { ignoreVary?: boolean }): Promise<Response | undefined> {
    for (const cache of this.stores.values()) {
      const hit = await cache.match(req, opts);
      if (hit) return hit;
    }
    return undefined;
  }
}

interface Worker {
  readonly fetched: string[];
  online: boolean;
  install(): Promise<void>;
  activate(): Promise<void>;
  request(path: string, init?: RequestInit & { mode?: RequestMode }): Promise<Response | undefined>;
}

/** Runs the worker built for `precache` over `files` (path -> body), sharing `caches` across versions. */
function worker(precache: Precache, files: Record<string, string>, caches: FakeCaches): Worker {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const state: Worker = {
    fetched: [],
    online: true,
    async install() {
      const waits: Promise<unknown>[] = [];
      handlers.install!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    },
    async activate() {
      const waits: Promise<unknown>[] = [];
      handlers.activate!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    },
    async request(path, init = {}) {
      let responded: Promise<Response> | undefined;
      const url = path.startsWith("http") ? path : ORIGIN + path;
      const { mode, ...rest } = init;
      const request = new Request(url, rest);
      Object.defineProperty(request, "mode", { value: mode ?? "cors" }); // Node refuses "navigate" in the constructor
      handlers.fetch!({ request, respondWith: (p: Promise<Response>) => { responded = p; } });
      return responded;
    },
  };
  const fetchStub = async (input: RequestInfo): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input.url, ORIGIN);
    state.fetched.push(url.pathname);
    if (!state.online) throw new TypeError("Failed to fetch");
    const body = files[url.pathname];
    if (body === undefined) return new Response("missing", { status: 404 });
    // As a CDN may answer: Vary: Origin, and no isolation headers on this one.
    const response = new Response(body, { status: 200, headers: { "Vary": "Origin", "Content-Type": "text/plain" } });
    return Object.defineProperty(response, "type", { value: "basic" }); // a same-origin fetch's, as in a browser
  };
  // In a worker a relative URL resolves against the worker's own; here against the booth's origin.
  const WorkerRequest = class extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === "string" ? new URL(input, ORIGIN) : input, init);
    }
  };
  new Function("self", "caches", "fetch", "Request", serviceWorkerSource(precache, SW))(self, caches, fetchStub, WorkerRequest);
  return state;
}

function build(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "booth-dist-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

const V1 = {
  "/receive/index.html": "<receiver>", "/index.html": "<app v1>", "/assets/index-a.js": "app()", "/cycles/cycles_booth.wasm": "cycles",
  "/slicer/engine/engine-mt.wasm": "mt", "/slicer/engine/engine-st.wasm": "st", "/pyodide/pyodide.asm.wasm": "py",
  "/slicer/engine/LICENSE": "license", "/slicer/README.md": "readme", "/_headers": "/*", "/sw.js": "old worker",
};

describe("offline booth", () => {
  test("keep the app, the multithreaded engine and the renderer ahead; the agent's Python and the other engine later", () => {
    const { entries } = precacheOf(build(V1));
    expect(entries.map(([url]) => url)).toEqual(["/assets/index-a.js", "/cycles/cycles_booth.wasm", "/index.html", "/slicer/engine/engine-mt.wasm"]);
  });

  test("install everything listed, then serve it offline with the isolation headers the threads need", async () => {
    const caches = new FakeCaches();
    const sw = worker(precacheOf(build(V1)), V1, caches);
    await sw.install();
    await sw.activate();
    sw.online = false;
    // A module script asks with an Origin header; the kept copy says Vary: Origin.
    const script = await sw.request("/assets/index-a.js", { headers: { Origin: ORIGIN } });
    expect(await script!.text()).toBe("app()");
    expect(script!.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
    expect(script!.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    // A page, any path or hash: the kept app.
    const page = await sw.request("/?s=1j.abc", { mode: "navigate" });
    expect(await page!.text()).toBe("<app v1>");
    expect(page!.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
  });

  test("keep what is fetched later the first time, then serve it offline", async () => {
    const caches = new FakeCaches();
    const sw = worker(precacheOf(build(V1)), V1, caches);
    await sw.install();
    expect(sw.fetched).not.toContain("/pyodide/pyodide.asm.wasm");
    expect(await (await sw.request("/pyodide/pyodide.asm.wasm"))!.text()).toBe("py");
    sw.online = false;
    expect(await (await sw.request("/pyodide/pyodide.asm.wasm"))!.text()).toBe("py");
  });

  test("leave local servers, other sites, uploads and the worker itself to the network", async () => {
    const sw = worker(precacheOf(build(V1)), V1, new FakeCaches());
    expect(await sw.request("http://127.0.0.1:5173/part.gcode")).toBeUndefined();
    expect(await sw.request("https://example.com/x.js")).toBeUndefined();
    expect(await sw.request("/sw.js")).toBeUndefined();
    for (const path of ["/receive/", "/receive", "/receive/index.html"]) {
      expect(await sw.request(path, { mode: "navigate" })).toBeUndefined();
    }
    expect(await sw.request("/assets/index-a.js", { method: "POST", body: "x" })).toBeUndefined();
    expect(await sw.request("/cycles/cycles_booth.wasm", { headers: { Range: "bytes=0-9" } })).toBeUndefined();
  });

  test("on an update download only what changed, and keep the version before for tabs still open on it", async () => {
    const caches = new FakeCaches();
    const v1 = worker(precacheOf(build(V1)), V1, caches);
    await v1.install();
    await v1.activate();
    const V2 = { ...V1, "/index.html": "<app v2>", "/assets/index-b.js": "app2()" };
    delete (V2 as Record<string, string>)["/assets/index-a.js"];
    const v2 = worker(precacheOf(build(V2)), V2, caches);
    await v2.install();
    await v2.activate();
    expect(v2.fetched.sort()).toEqual(["/assets/index-b.js", "/index.html"]); // the engine and Cycles were copied
    expect(await caches.keys()).toHaveLength(2);
    v2.online = false;
    expect(await (await v2.request("/", { mode: "navigate" }))!.text()).toBe("<app v2>");
    expect(await (await v2.request("/assets/index-a.js"))!.text()).toBe("app()"); // an old tab's file
    // A third version drops the first.
    const V3 = { ...V2, "/index.html": "<app v3>" };
    const v3 = worker(precacheOf(build(V3)), V3, caches);
    await v3.install();
    await v3.activate();
    expect(await caches.keys()).toHaveLength(2);
    expect(await caches.match("/assets/index-a.js", { ignoreVary: true })).toBeUndefined();
  });

  test("a page comes from the network when online, so a deploy shows at once", async () => {
    const caches = new FakeCaches();
    const sw = worker(precacheOf(build(V1)), { ...V1, "/": "<app fresh>" }, caches);
    await sw.install();
    expect(await (await sw.request("/", { mode: "navigate" }))!.text()).toBe("<app fresh>");
  });

  test("a failed download fails the install, which runs again on the next visit", async () => {
    const files: Record<string, string> = { ...V1 };
    const precache = precacheOf(build(V1));
    delete files["/cycles/cycles_booth.wasm"];
    const sw = worker(precache, files, new FakeCaches());
    await expect(sw.install()).rejects.toThrow(/cycles_booth\.wasm: HTTP 404/);
  });
});
