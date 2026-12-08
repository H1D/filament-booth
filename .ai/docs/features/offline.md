# Offline

The booth as an installable web app that works offline after one visit. A service worker keeps the app and its engines; the manifest makes it installable and lets an installed booth open part files from the operating system.

```toon
status: active
depends_on[2]: booth,print
entry_point: src/offline/sw.js

files[6]{path,purpose}:
  src/offline/sw.js,the service worker: precache with per-file revisions; network-first pages; kept files with the cross-origin isolation headers; this version's cache first
  src/offline/register.ts,registers the worker in production builds; storage persistence when installed; launchQueue opens handed-over files
  tools/offline/precache.ts,build step (vite.config.ts plugin): lists dist files and revisions and writes dist/sw.js
  tools/offline/check.ts,bun run offline:check: serve the build then go offline then slice the sample in Chromium
  public/manifest.webmanifest,name and icons and file handlers for .stl .3mf .obj and G-code
  tests/offline.test.ts,the worker against stand-in caches and network

rules[5]:
  Every response the worker hands out carries COOP and COEP: the slicer and Cycles need SharedArrayBuffer
  Cache lookups ignore Vary: kept copies were fetched without Origin and module scripts ask with one
  Pages are network-first (4 s) so a deploy shows at once; files are cache-first
  The agent's Pyodide and the single-threaded engine are kept on first use, not precached
  Requests to other origins (the OrcaSlicer plugin's 127.0.0.1 server) are never intercepted
```
