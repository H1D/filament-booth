# Controls

The React rail on the right. Collapsible sections for scenes, part, filament, lights, backdrop and world, camera, output, setup and agent. Every control reads `Booth` through `useSyncExternalStore` and writes through `booth.update`.

```toon
status: stable
depends_on[3]: booth,preview,photo
entry_point: src/App.tsx
test_cmd: bunx vitest run tests/ui-controls.test.tsx tests/ui-agent.test.tsx tests/ui-panels.test.tsx tests/ui-model.test.ts tests/ui-wire.test.ts tests/ui-bounds.test.ts tests/ui-color.test.ts tests/ui-photo-session.test.ts

files[30]{path,purpose}:
  src/App.tsx,app shell
  src/main.tsx,builds the real parts and mounts the app
  src/index.css,all styles in plain CSS
  src/ui/wire.ts,connections between Booth and the viewport and the UI store
  src/ui/store.ts,observable for UI state that is not in the document
  src/ui/hooks.ts,how components reach Booth
  src/ui/host.tsx,context that carries the app's parts to components
  src/ui/model.ts,what each rail section means as data
  src/ui/mappings.ts,how a value maps onto a range input
  src/ui/color.ts,sRGB hex for the picker against linear RGB in the document
  src/ui/controls.tsx,labelled slider and numeric field and select and toggle
  src/ui/Rail.tsx,the rail
  src/ui/Welcome.tsx,the once-per-device welcome splash (a modal dialog in its own React root)
  src/ui/welcome-state.ts,whether this device has seen the splash (booth.welcomed and ?welcome)
  src/ui/file-drop.ts,dropping a part anywhere on the window
  tools/ui/welcome-audit.ts,measures the splash (contrast and saliency and a11y and layout) and scores it
  src/ui/Section.tsx,collapsible section with reset-when-modified
  src/ui/ScenesPanel.tsx,the scene list: switch and add (a copy of the one on show) and rename and remove and Render all and Download all
  src/ui/zip.ts,stored (uncompressed) ZIP writer with CRC-32 for Download all
  src/ui/PartPanel.tsx,slicing settings or read-only G-code facts and pose
  src/ui/FilamentPanel.tsx,filament preset and colour and finish and imperfections
  src/ui/LightsPanel.tsx,looks and per-light controls
  src/ui/PropsPanel.tsx,props beside the part: add menu (native popover) and per-prop transform and material and STL re-import
  src/ui/WorldPanel.tsx,backdrop and HDR world
  src/ui/CameraPanel.tsx,focal presets and aperture and focus tool
  src/ui/OutputPanels.tsx,aspect and size and samples and time limit and AgX look and transparent background
  src/ui/SetupPanel.tsx,export and import of the setup JSON
  src/ui/AgentPanel.tsx,Agent section (switch and port and token and privacy note) and the top bar badge
  src/ui/Stage.tsx,the viewport host and drop target
  src/ui/TopBar.tsx,top bar with the PHOTO button
```

## Design Notes

- Pattern follows the keenface project. Rail sections collapse, show a reset when modified, and sliders carry a numeric readout.
- Limits come from `BOUNDS` in `src/document.ts`. Do not hard-code a min or max in a panel.
- The welcome splash is mounted by `main.tsx` in its own root before the preview starts, so it takes `Booth` as a prop rather than the host context. It shows once per device; automated browsers skip it unless the URL has `?welcome`.
- Focal presets keep the framing by moving the camera (`setFocal` in `src/edits.ts`).
- Plain CSS and native inputs. Popovers and menus use the native Popover API, never hand-rolled z-index.
- `PhotoSession` files each photo under its scene (`byScene` keeps the newest per scene) and `takeAll(ids)` is the render queue: one scene after another through the same photo card, a failed photo moves on, Cancel ends the queue. Download all zips `byScene` uncompressed, since PNG is already compressed. `connectPhotos` (wire.ts) drops a removed scene's photo and every photo once the part changes.
- UI-only state (open sections, focus tool, photo card) lives in `src/ui/store.ts`, not in the document.

## Gotchas

- `dev/panels.html` runs the panels with fakes from `dev/fakes.ts`. `bun run ui:drive` drives it (27 checks). It does not exercise the real viewport or engines.
- oxlint's hooks rule reads any callback parameter named `use` as a React hook.
- `src/ui/StatusLine.tsx`, `src/ui/icons.tsx` and `src/ui/download.ts` are small helpers not listed above.
