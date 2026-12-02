# Controls

The React rail on the right (below the preview on a phone). Skip links (one Tab stop shown over the top of the rail when Tab reaches it; arrow keys pick a section and Enter puts focus on its first control), a scene strip, then collapsible sections: Look (the look and the backdrop: the look's own, a plain colour, Custom or Transparent), Photo settings, Filament, Lights (every light's On/Off and brightness in its row; these four open), Camera and lens, Backdrop paper and environment, Props, Part and slicing, Setup, Agent. Every control reads `Booth` through `useSyncExternalStore` and writes through `booth.update`. Undo and redo (`booth.undo`, `booth.redo`) cover every edit and scene change; `tools/ui/usability.ts` measures how easy all of it is to use.

```toon
status: stable
depends_on[3]: booth,preview,photo
entry_point: src/App.tsx
test_cmd: bunx vitest run tests/ui-controls.test.tsx tests/ui-agent.test.tsx tests/ui-panels.test.tsx tests/ui-model.test.ts tests/ui-wire.test.ts tests/ui-bounds.test.ts tests/ui-color.test.ts tests/ui-photo-session.test.ts

files[41]{path,purpose}:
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
  src/ui/TopBar.tsx,top bar: Open file and Undo and Redo and Copy link and Take photo
  src/ui/LookPanel.tsx,the look chips with a line on each and the background colour chips
  src/ui/shortcuts.ts,Ctrl+Z and Ctrl+Shift+Z (Command on a Mac) and when a text field keeps them
  src/ui/share-link.ts,copies the setup link and says so in a toast
  src/ui/reveal.ts,scrolls a section or light that a click opened into view
  src/ui/stage-actions.ts,the sample part and the turn step
  src/ui/feedback.ts,how long a field's note or error stays
  src/ui/history-note.ts,Undo and Redo with a toast naming where the change was
  src/ui/disclosure.tsx,a collapsible block whose header row is the toggle and then its quick controls
  src/ui/PhotoCard.tsx,the photo card: progress and Save and the full-size view
  src/ui/how-made.ts,how a finished photo was made, in the card's words
  tools/ui/usability.ts,the usability benchmark: 20 tasks costed with KLM on desktop and phone and 20 checks
```

## Design Notes

- Hints are text under the control, linked by `aria-describedby`, never `title` tooltips: touch screens and keyboards have no hover.
- An edit that throws work away says so: removing a light, scene or prop, a section Reset, or a look, material or lens profile picked over hand edits shows a toast with Undo. Its Undo is a `restore` that writes back exactly what was replaced (`restoreOf` and `SECTION_PATHS` in `model.ts`, `booth.restoreScene`), so edits made since are kept. When the removed button takes focus with it, focus moves to Undo.
- A note under a field is tied to the value it is about (`useFeedback(value)`), and typing is tied to the value it was typed against: when the value changes another way (the slider, Undo, a reset) both go. `parseTyped` reads a number with the field's own prefix and unit words only.
- Slider arrow keys step the value through `mapping.nudge` (a log scale moves by about 12 percent), so every slider moves by keyboard.
- Escape is used once, by one handler in `App.tsx`: a field that drops typing marks it used, then the focus tool, the photo card when focus is in it, a toast, the missing-file prompt, a notice, an error banner and the photo card, in that order. Reset everything is a modal `<dialog>` that starts on Keep.
- Typed numbers go through `NumberField` (`controls.tsx`): a refused, clamped or past-the-slider value says so under the field (`feedback.ts`). An error about text still in the box stays until it is fixed.
- The photo card is a manual popover placed right after the top bar: top layer for paint, near in Tab order. Keyboard users are moved to Cancel while it renders and to Save when it is done.
- A finished photo says how it was made (`howMade`, src/ui/how-made.ts): path traced on the graphics card or in Blender Cycles in the line under Save, and a quick render from the raster fallback as its own line above Save, since its light is simpler than the settings describe.
- Sections, light rows and prop rows are `Disclosure`s, not `<details>`: a header row with the toggle button first and its quick controls (Reset, watts, On) after it, so Tab reads left to right and never jumps back up. Folds inside a section are still `<details>`.
- `booth.continuous(fn)` marks edits from a drag (a range thumb, an orbit, typing a name) so they make one undo step; every other edit is its own step.
- A typed value that is refused or clamped says why under the field (`role="alert"`). Colour fields take hex or CSS colour names.
- On a phone the photo card is a sheet along the bottom with Save and Cancel in reach; Close and Escape put it away and Photos (n) on the preview brings it back.
- The preview takes focus: arrow keys orbit, + and - zoom, F frames the part.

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
- A section's marker and Reset cover only what the section shows: the transparent background belongs to Look, so Photo settings ignores it; Camera and lens covers the camera's angles too, and its Reset frames the part again. A shape change moves an aperture still at the part's default along with it.
- The row's toggle for a light or prop reads "Top softbox settings", apart from its switch. Toast words go into a status region that is always mounted, so screen readers read each new one.
- A picked Custom backdrop holds only while the colour and scene it was picked in stand; a look, scene, Reset or Undo lets it go. Undo of a look names the look. While a photo renders, a thumbnail shows its finished photo with a way back to the one in progress.
- A lens or frame-shape change (`keepFramed` in `model.ts`) keeps what was automatic: a camera that stood framed is framed again and an aperture at the part's default takes the new default. Camera and lens is marked when the camera is no longer framed (a zoom). A changed look can be put back with Reapply; its replacement note names only what was changed.
- Ctrl+Enter (Cmd+Enter) takes a photo from anywhere (`aria-keyshortcuts` on Take photo). Escape leaves the skip toolbar. Toasts move focus to Undo only after a key press. A field's error belongs to its scene and is cleared by its section's Reset (sections re-key `SceneKeyContext`).
- Render all drops a queued scene that is removed (`PhotoSession.keepQueued`, from `connectPhotos`). A photo looked at while another renders goes back when that run ends. File names carry seconds.
- New props stand beside the part (a block to its right, a wall behind it). Switches with On/Off words carry the word on show in their name ("Top softbox: Off").
