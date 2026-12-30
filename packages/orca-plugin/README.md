<p align="center"><img src="icon.png" width="112" height="112" alt=""></p>

<h1 align="center">Filament booth for OrcaSlicer</h1>

<p align="center">
<b>Pro photos of your print before you print it.</b><br>
Slice in OrcaSlicer, open the Photo tab, press Take photo: every layer line of your G-code, in your
filament's colour. Nothing is uploaded.
</p>

<p align="center"><img src="media/photo-benchy.jpg" width="640" alt="A silk copper 3DBenchy on a dark backdrop, lit from one side, every layer line visible"></p>

<p align="center"><sub>Above: the G-code OrcaSlicer 2.5.3 sliced for a Bambu Lab A1 mini, 0.2 mm layers, in the
booth's Dark look. Nothing was edited.</sub></p>

## How it works

**1. Slice the plate.** The plugin adds a **Photo** tab after Prepare, Preview, Device and Project.
Until there is a slice it asks for one: it never slices or changes your settings itself.

![The Photo tab in OrcaSlicer before a slice: "Slice the plate to photograph it"](media/orcaslicer-slice-first.png)

**2. Open Photo.** The sliced plate is already there, in the filament it prints with. Pick a look,
turn the part, frame it.

![The Photo tab after a slice: the Benchy's G-code in the booth, Dark look, with the look and filament controls on the right](media/orcaslicer-photo-tab.png)

**3. Take photo, then Save.** The photo goes to your **Pictures** folder.

Slice again and the tab follows: the new G-code opens in place and the camera stays where you put it.
Change the plate after slicing and the tab says so until you slice again.

## Examples

| PLA Silk, gold, *Dark* look | PLA Matte, red, *Rim* look | PETG, blue, *Gradient* look |
| --- | --- | --- |
| ![Gold silk Benchy on a dark backdrop](media/example-silk-dark.jpg) | ![Red matte Benchy with a rim light](media/example-matte-rim.jpg) | ![Blue PETG twisted vase on a gradient](media/example-twist-gradient.jpg) |

## Install

Needs OrcaSlicer 2.5 or later (built and checked against 2.5.3).

1. Download [`filament_booth_any.py`](filament_booth_any.py).
2. In OrcaSlicer open **Plugins** and install it from a file.
3. Say **Yes** to the one permission prompt (below). The **Photo** tab appears.

## In the tab

- **Filament** shows a numbered swatch for each visible filament on a multicolour print, up to eight.
  Pick one to change its colour, finish or gloss. The booth reads tool changes and colours from
  the G-code. Your edits survive a new slice with the same project name and visible filament list.
- **Only what a photo needs is open**: Look and Filament. Photo settings, lights, camera, backdrop and
  props are folded away underneath. There is no file to open and no link to share: the part is your
  plate.
- **Offline**: after the first visit the booth runs from its own cache, so the tab works without a
  connection.

## Privacy and permissions

| Permission | Why |
| --- | --- |
| Read OrcaSlicer's own temporary folder (`…/orcaslicer_model`) | Where OrcaSlicer writes each slice's G-code. Nothing else is read. |
| Write to your Pictures folder | Where Save puts photos. The tab's web view cannot download files. |
| Threads | Handing over a large G-code and writing a photo without holding OrcaSlicer up. |

No network permission: the plugin opens no connection. The tab's web view loads the booth from
[booth.artems.net](https://booth.artems.net), which slices nothing and uploads nothing: it renders
in the tab, on your computer.

## How it works inside

| OrcaSlicer API | Used for |
| --- | --- |
| `orca.pages.PagesPluginCapabilityBase` (`get_name`, `get_icon`, `get_ui`, `on_message`, `post_message`) | The Photo tab, its icon, and the messages between the plugin and the booth on `window.orca`. |
| Lifecycle events `SliceStarted`, `GCodeExportFinished`, `SlicingJobComplete` | A slice's start, the path of the G-code it wrote, and whether it finished or was cancelled. |
| `ObjectAdded`, `ObjectDeleted`, `ObjectTransformed`, `ObjectChanged`, `PresetSelected`, `PlateSelected`, `PlateDeleted`, `NewProject`, `ProjectOpened`, `ProjectClosed` | When the slice on show no longer matches the plate. |
| `orca.host.plater().project_path()`, `orca.host.model().objects()` | The photo's name: the project, or the first object. |
| `orca.host.plugin.storage()`, `orca.request_permissions` | The tab icon's file; the one prompt above. |

- OrcaSlicer slices every plate to a G-code file of its own and reports its path in
  `GCodeExportFinished`, on the slicing thread. The plugin notes it and offers it when
  `SlicingJobComplete` says the slice finished.
- The booth asks for the G-code by id and the plugin sends it over OrcaSlicer's page bridge in 1 MB
  messages (base64 for binary G-code). 24 MB takes about 0.2 s. There is no local server.
- The tab's web view is Edge WebView2 on Windows, WKWebView on macOS and WebKitGTK on Linux. Where it
  has WebGPU the booth path traces on your GPU as in a browser. WebKitGTK has neither WebGPU nor
  threads Cycles can run on, so on Linux the tab takes the booth's quick render; for the full one,
  export the G-code and drop it on [booth.artems.net](https://booth.artems.net) in Chrome.
- OrcaSlicer styles every page its tabs show (buttons, inputs, colour scheme). The booth takes those
  styles out again in the tab.

Checked in OrcaSlicer 2.5.3 on Linux: the tab before and after a slice, a re-slice, a photo saved to
Pictures, and the tab with the booth's server down. Not yet checked on Windows or macOS.

To work on the booth itself, point the tab at a local one: start OrcaSlicer with
`FILAMENT_BOOTH_URL=http://127.0.0.1:5173/` after `bun run dev`.

Tests: [`tests/orca-plugin.test.ts`](../../tests/orca-plugin.test.ts) runs the plugin under a stand-in
`orca` module shaped like OrcaSlicer 2.5.3's, [`tests/orca-link.test.ts`](../../tests/orca-link.test.ts)
the booth's side of the same messages.

## License

AGPL-3.0-only, like the rest of [filament-booth](https://github.com/H1D/filament-booth).
