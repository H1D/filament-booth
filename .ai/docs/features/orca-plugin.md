# OrcaSlicer plugin

A single-file Python plugin for OrcaSlicer 2.5 (packages/orca-plugin/filament_booth_any.py): one Pages capability, a **Photo** tab in OrcaSlicer's main window whose web view opens the booth. After every slice the plugin hands the booth the G-code OrcaSlicer wrote, over OrcaSlicer's page bridge (`window.orca`), and saves photos to ~/Pictures. It never slices, never edits a preset and opens no network connection.

```toon
status: active
depends_on[2]: booth,print
entry_point: packages/orca-plugin/filament_booth_any.py

files[8]{path,purpose}:
  packages/orca-plugin/filament_booth_any.py,the plugin (PEP 723 header; no dependencies); _any suffix is what the Orca Cloud Plugin Hub requires
  src/orca/link.ts,the booth's side: findOrcaBridge; OrcaLink (hello / state / fetch / chunk / save); filamentEdit; dropHostStyles
  src/ui/Stage.tsx,OrcaEmpty and OrcaBanner: ask for a slice; slicing; stale; failed
  packages/orca-plugin/README.md,GitHub readme with real OrcaSlicer 2.5.3 screenshots in media/
  packages/orca-plugin/HUB.md,the Plugin Hub listing description (Markdown; absolute raw.githubusercontent image URLs; starts with a pitch not a heading)
  packages/orca-plugin/icon.png,512 px icon for the hub's upload form (resized to 320)
  tests/orca-plugin.test.ts + tests/fixtures/orca_harness.py,the plugin under a stand-in orca module shaped like OrcaSlicer 2.5.3
  tests/orca-link.test.ts,the booth's side against a stand-in bridge

rules[8]:
  Target OrcaSlicer v2.5.3 source; the wiki and main-branch skill describe newer APIs
  A slice is GCodeExportFinished (slicing thread; ctx.msg is the temp G-code path) then SlicingJobComplete (UI thread; Ok with empty msg means finished)
  get_icon must return a file: a tab without an icon has no width once OrcaSlicer compacts the tab labels
  model().objects() is a method
  Messages are JSON over the bridge in about 1 MB pieces (text, or base64 for binary G-code and photos); no server
  OrcaSlicer injects orca-plugin-defaults and orca-host-theme-vars styles into every tab page; dropHostStyles removes them
  In OrcaSlicer (host.orca set) the booth opens no files, shows no share link, setup or agent, and starts with only Look and Filament open
  On Linux the tab is WebKitGTK: no WebGPU and Cycles' threads fail, so photos take the raster engine; real-app check under headless gamescope (docs/development.md)
```
