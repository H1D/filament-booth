/**
 * precache.ts: writes the booth's service worker (src/offline/sw.js) into the build, with the
 * list of files it keeps for working offline and a revision for each, so an update downloads
 * only what changed.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Files the booth fetches only for some users, kept the first time they are fetched instead:
 * the agent's Python (only with an agent connected) and the single-threaded slicer engine (only
 * without cross-origin isolation, which the deployed booth always has). And files no page
 * fetches: notices, the server's header rules, the worker itself.
 */
const LATER = [/^\/pyodide\//, /^\/slicer\/engine\/engine-st\./, /^\/slicer\/engine\/engine-mt64\./];
const NEVER = [/^\/receive\/index\.html$/, /^\/sw\.js$/, /^\/_headers$/, /\.md$/i, /\/(LICENSE|NOTICE)[^/]*$/, /\.(br|gz)$/];

export interface Precache {
  readonly version: string;
  readonly entries: readonly (readonly [url: string, revision: string])[];
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** The files in the build to keep before they are needed, each with a content revision. */
export function precacheOf(outDir: string): Precache {
  const entries = filesUnder(outDir)
    .map((path) => ({ path, url: `/${relative(outDir, path).split(sep).join("/")}` }))
    .filter(({ url }) => !NEVER.some((re) => re.test(url)) && !LATER.some((re) => re.test(url)))
    .map(({ path, url }) => [url, createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const version = createHash("sha256").update(JSON.stringify(entries)).digest("hex").slice(0, 16);
  return { version, entries };
}

/** The service worker's source for this precache. */
export function serviceWorkerSource(precache: Precache, source: string): string {
  return `const VERSION = ${JSON.stringify(precache.version)};\n`
    + `const PRECACHE = ${JSON.stringify(precache.entries)};\n${source}`;
}

/** Writes `sw.js` into a finished build. */
export function writeServiceWorker(outDir: string, swSource: string): Precache {
  const precache = precacheOf(outDir);
  writeFileSync(join(outDir, "sw.js"), serviceWorkerSource(precache, swSource));
  return precache;
}
