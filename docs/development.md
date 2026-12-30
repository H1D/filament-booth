# Development

## Run it

```sh
bun install
bun run dev        # http://localhost:5173
```

The page must be cross-origin isolated (the slicer and Cycles use wasm threads). The Vite dev and
preview servers send the headers. Any other host must send them too. `bun run build` writes the
static app to `dist/`.

The design note is `docs/design.md`. Read it before changing a module boundary.

## Checks

- `bun run test` runs the unit tests (Vitest, Node). `bun run typecheck` and `bun run
  typecheck:dev` check the app and the tooling.
- `bun run ui:drive` drives the React panels on `dev/panels.html` in headless Chromium, with
  stand-ins for the viewport, the slicer and the photo engine.
- `bun run agent:drive` runs the agent's Python on `dev/agent.html` with the real Python worker and a
  real `Booth` over stand-ins. `bun run agent:e2e` runs the whole path with nothing faked: the real
  bridge driven by an MCP client, the real app in Chromium, and a Cycles photo of 160 by 200 pixels.
  It needs only `/usr/bin/chromium`, takes about a minute and a half, and accepts `--gpu` for the
  gamescope session.
- `bun run e2e [flow numbers] [table] [hero]` runs the real app end to end: real parts dropped on the
  window, real controls clicked, the WebGPU preview and Cycles photos measured by pixels. It needs
  a GPU, `gamescope` and `/usr/bin/chromium`, because headless Chromium only offers a software
  WebGPU adapter. It re-runs itself inside a headless gamescope and drives a headful Chromium there.
  Test parts come from `$BOOTH_REF` (default `~/.t3/scratch/lekv2-photoreal-ref`) and native
  Blender from `$BLENDER` (default `~/apps/blender-5.2.3-linux-x64/blender`). Screenshots and
  photos go to `tools/e2e/out/`. Flow 12 alone renders the 180 mm part at 1600 x 1600 and 256
  samples, half an hour or more here (about 40 minutes at 1600 x 2000), so it sets the time limit to No limit (the app's default is 5
  minutes). Flow 13 sets a 30 second limit and checks that a 64 sample photo stops early.
  Run `bun run e2e 14 15 16` to slice the bundled two-colour 3MF and check the preview, a single
  filament edit, the downloaded PNG and Reset in WebGPU, Cycles and Raster respectively.
  `table` (preview against Cycles brightness for the five looks)
  and `hero` (the preview against an old reference still) run only when named.
- `bun tools/parity/run.ts` renders parity fixtures in the browser's Cycles and in native
  Blender 5.2.3 and prints PSNR and pixel statistics. `--scale` and `--cancel` measure a
  10-million-triangle render and cancelling. See `cycles/README.md` for the numbers.
- `tools/viewport/drive.mjs` and `tools/print/drive.mjs` drive the viewport and print pipeline
  dev pages on their own.
- `bun run offline:check` (after `bun run build`) serves the build, lets the service worker install,
  cuts the network and slices the sample part in Chromium: the booth must still be cross-origin
  isolated and slice offline. `tests/offline.test.ts` covers the worker itself.
- `tests/orca-plugin.test.ts` runs the OrcaSlicer plugin (`packages/orca-plugin`) with `python3`
  under a stand-in `orca` module; `tests/orca-link.test.ts` runs the booth's side of its messages
  (`src/orca/link.ts`).
- `tools/check-clean-checkout.sh` builds and tests a fresh checkout of HEAD.

### Checking the OrcaSlicer plugin in OrcaSlicer

The plugin's screenshots come from OrcaSlicer 2.5.3 itself, run on a headless gamescope display so
nothing opens on the desktop. On this CachyOS machine that took:

- The Linux AppImage from the v2.5.3 release, extracted with `--appimage-extract` (no FUSE).
- WebKitGTK 4.1, which the AppImage expects from the system: `pacman -Sp webkit2gtk-4.1 harfbuzz-icu
  hyphen libmanette woff2` gives the package URLs without root; their `usr/lib` goes into
  `squashfs-root/lib`, which switches the launcher to its bundled-WebKit mode. WebKit spawns its
  helpers from the hard-coded `/usr/lib/webkit2gtk-4.1`, so OrcaSlicer runs under
  `bwrap --dev-bind / / --overlay-src /usr/lib --tmp-overlay /usr/lib --bind <pkg>/usr/lib/webkit2gtk-4.1 /usr/lib/webkit2gtk-4.1`,
  with `WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1`, `XDG_DATA_DIRS=/usr/local/share:/usr/share`
  (bundled mode otherwise hides the MIME database and GTK cannot load a PNG), `SSL_CERT_FILE`, and
  `HOME`/`XDG_*` pointing at a scratch folder.
- `gamescope --backend headless -W 1600 -H 1000` for the display. Screens are captured per window
  with `ffmpeg -f x11grab -window_id <id>` (the root window is black under gamescope); `xdotool`
  clicks reach WebKit pages that are not modal, and keys reach GTK dialogs.
- No setup wizard: an `OrcaSlicer.conf` with `models` (`{"vendor":"BBL","model":"Bambu Lab A1
  mini","nozzle_diameter":"0.4"}`), `filaments` and `presets` (`machine`, `process`, `filaments`).
- The plugin in its own folder, `orca_plugins/filament_booth/filament_booth_any.py`, with an
  `.install_state.json` that enables it and grants `fs_read: ["/tmp/orcaslicer_<uid>/orcaslicer_model/*"]`,
  `fs_readwrite: ["<HOME>/Pictures/*"]` and `threading: true`, which is what answering the install
  prompt writes.
- `FILAMENT_BOOTH_URL=http://127.0.0.1:4391/` in OrcaSlicer's environment points the Photo tab at a
  local `bun run build && bunx vite preview --port 4391` (or `bun run dev`'s 5173) instead of
  booth.artems.net. Slice with **Slice plate**, then open the **Photo** tab: the booth's own log is not
  visible there, so anything the page must report goes to the plugin over `window.orca`.
- `bun tools/ui/welcome-audit.ts [label]` builds the app and measures the welcome splash at eleven
  viewports in headless Chromium: text and button contrast against the pixels behind them, an
  Itti-Koch saliency map with predicted fixations, axe-core, focus and keyboard behaviour, layout,
  once-per-device and timing. It prints a score out of 10 and writes screenshots, saliency maps and
  `report.json` to `tools/ui/out/welcome/<label>/`.

The welcome splash shows once per device (`booth.welcomed` in localStorage). `?welcome` shows it
again. Automated browsers (`navigator.webdriver`) skip it, so the drivers above are never blocked by
it.

Development builds put the live parts on `window.boothDev` for the e2e driver, and `?no-cycles`
makes the Cycles engine report that it does not fit, to check the raster fallback.

## Rebuilding the Cycles module

The built module is committed in `public/cycles/`, so the app builds without the toolchain.
`cycles/build.sh` rebuilds it after a change to `cycles/api/`, a patch or a version pin. It
fetches emsdk and the sources on first use, about 3 GB outside the checkout. `cycles/README.md`
has the steps, the patches and what each build switch does.
