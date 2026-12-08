**Pro photos of your print before you print it.** Slice in OrcaSlicer, open the Photo tab, press Take photo: every layer line of your G-code, in your filament's colour. Nothing is uploaded.

![A silk copper Benchy on a dark backdrop, every layer line visible](https://raw.githubusercontent.com/H1D/filament-booth/main/packages/orca-plugin/media/photo-benchy.jpg){width=600 align=center}

## 📸 How it works

1. **Slice the plate.** The plugin adds a **Photo** tab next to Prepare and Preview. It never slices or changes your settings itself: until there is a slice, it asks for one.
2. **Open Photo.** The sliced plate is already there, in the filament it prints with. Pick a look, turn the part, frame it.
3. **Take photo, then Save.** The photo goes to your **Pictures** folder.

![The Photo tab in OrcaSlicer with the sliced Benchy in the booth](https://raw.githubusercontent.com/H1D/filament-booth/main/packages/orca-plugin/media/orcaslicer-photo-tab.png)

Slice again and the tab follows: the new G-code opens in place and the camera stays where you put it. Change the plate after slicing and the tab says so until you slice again.

## ✨ What you get

- **The filament from the G-code**: its colour and the nearest finish by name (Silk, Matte, PETG, PLA).
- **Five lighting looks**: Studio, Dark, Gradient, Rim and Raking. Lights, camera, backdrop and props are folded away until you want them.
- **Works offline** after the first visit.

## 🎨 Examples

| PLA Silk, gold, Dark | PLA Matte, red, Rim | PETG, blue, Gradient |
| --- | --- | --- |
| ![](https://raw.githubusercontent.com/H1D/filament-booth/main/packages/orca-plugin/media/example-silk-dark.jpg) | ![](https://raw.githubusercontent.com/H1D/filament-booth/main/packages/orca-plugin/media/example-matte-rim.jpg) | ![](https://raw.githubusercontent.com/H1D/filament-booth/main/packages/orca-plugin/media/example-twist-gradient.jpg) |

## 🚀 Setup

1. Subscribe, then enable **Filament booth** under **Plugins**.
2. Say **Yes** to the permission prompt: read the G-code OrcaSlicer slices to, and write photos to your Pictures folder.
3. Open the **Photo** tab.

> [!NOTE]
> On Windows and macOS the booth path traces on your GPU. On Linux OrcaSlicer's web view has no WebGPU, so the tab makes a quick render; for the full one, export the G-code and drop it on [booth.artems.net](https://booth.artems.net) in Chrome.

## 🔒 Privacy

The plugin opens no network connection: it passes the G-code to the tab over OrcaSlicer's own page bridge. The booth renders in the tab, on your computer. No file leaves it.

Open source (AGPL-3.0): [github.com/H1D/filament-booth](https://github.com/H1D/filament-booth/tree/main/packages/orca-plugin), where the README lists every OrcaSlicer API it uses.
