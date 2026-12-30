import { expect, test } from "vitest";
import { Booth } from "../src/booth";
import { defaultDocument, parseDocument } from "../src/document";
import { editFinish } from "../src/edits";
import { printPalette } from "../src/palette";
import { PrintSession } from "../src/print/session";
import { decodeShareHash, encodeShareHash } from "../src/share";
import { sectionState } from "../src/ui/model";
import { recordingJob } from "./support/print";

const GCODE = `; filament_colour = #ff0000,#00ff00
; filament_settings_id = "PLA Matte";"PLA Silk"
M83
; CHANGE_LAYER
G1 Z0.2
; FEATURE: Outer wall
; LINE_WIDTH: 0.42
G1 X10 Y10 F6000
T0
G1 X20 E0.3
T1
G1 X30 E0.3`;

function setup() {
  const booth = new Booth({
    storage: { getItem: () => null, setItem: () => {} },
    print: {
      async open(source, settings) {
        const session = new PrintSession();
        const opened = await session.open(source, settings, recordingJob());
        return { source, ...opened, liteMesh: () => session.lite(recordingJob()) };
      },
      reslice: () => { throw new Error("unexpected reslice"); },
      dispose() {},
    },
    takePhoto: () => { throw new Error("unexpected photo"); },
  });
  const palette = () => {
    if (booth.print.status !== "ready") throw new Error(JSON.stringify(booth.print));
    return printPalette(booth.doc.filament, booth.print.loaded)!;
  };
  const paint = () => {
    const { source, slots } = palette();
    booth.update(editFinish({ source, ...slots[1] }, (s) => { s.recipe.colorHex = "#0000ff"; }));
  };
  return { booth, palette, paint };
}

test("changing one slot keeps the mesh and layer shading, survives a share and resets to the file", async () => {
  const { booth, palette, paint } = setup();
  booth.update((d) => { d.filament.gloss = 0.17; });
  await booth.open(new File([GCODE], "box.gcode"));
  expect(palette().slots.map((s) => s.finish.presetId)).toEqual(["pla-matte", "pla-silk"]);
  const before = booth.scene.part!;
  paint();
  const after = booth.scene.part!;
  expect(after.mesh).toBe(before.mesh);
  expect(after.material.palette![0]).toBe(before.material.palette![0]);
  expect(after.material.palette![1].layers).toBe(before.material.palette![1].layers);
  expect(after.material.palette![1].baseColor).toEqual([0, 0, 1]);
  expect(booth.filamentModified).toBe(true);
  const saved = await decodeShareHash(await encodeShareHash(booth.doc));
  expect(saved?.doc.filament.palette).toEqual(booth.doc.filament.palette);
  const { source, slots } = palette();
  booth.update(editFinish({ source, ...slots[1] }, (s) => { s.recipe.colorHex = "#00ff00"; }));
  expect(booth.doc.filament.palette).toBeNull();
  expect(booth.filamentModified).toBe(false);
  paint();
  const reset = sectionState("filament", booth).reset!;
  booth.update(reset);
  expect(booth.filamentModified).toBe(false);
  expect(booth.doc.filament.gloss).toBe(0.17);
  expect(palette().slots[1].finish.recipe.colorHex).toBe("#00ff00");
  paint();
  await booth.open(new File([GCODE, "\n; new file"], "box.gcode"));
  expect(palette().slots[1].finish.recipe.colorHex).toBe("#00ff00");
  booth.dispose();
});

test("Orca edits survive a new slice of the same project until the filament list changes", async () => {
  const { booth, palette, paint } = setup();
  const open = (text: string, name = "box.gcode") => booth.open(new File([text], name), { fromOrca: true });
  await open(GCODE);
  paint();
  await open(GCODE + "\n; new slice");
  expect(palette().slots[1].finish.recipe.colorHex).toBe("#0000ff");
  await open(GCODE, "other.gcode");
  expect(palette().slots[1].finish.recipe.colorHex).toBe("#00ff00");
  await open(GCODE.replace("#00ff00", "#123456"));
  expect(palette().slots[1].finish.recipe.colorHex).toBe("#123456");
  booth.dispose();
});

test("old documents have no overrides and invalid or repeated tools are rejected", () => {
  const doc = defaultDocument();
  expect(parseDocument({ ...doc, filament: { ...doc.filament, palette: undefined } }).filament.palette).toBeNull();
  const slot = { ...doc.filament, tool: 1 };
  doc.filament.palette = { source: "part", slots: [slot, slot] };
  expect(() => parseDocument(doc)).toThrow(/duplicate tool/);
  doc.filament.palette.slots = [{ ...slot, tool: 64 }];
  expect(() => parseDocument(doc)).toThrow(/tool/);
});

test("switching to a monochrome slice retires every scene's palette even when keeping the camera", async () => {
  const { booth, paint } = setup();
  const open = (text: string) => booth.open(new File([text], "box.gcode"), { fromOrca: true, keepCamera: true });
  await open(GCODE);
  paint();
  const first = booth.scenes[0].id;
  booth.addScene();
  await open(GCODE.replace("T1", "T0"));
  expect(booth.print.status).toBe("ready");
  expect(JSON.parse(booth.exportJson()).filament.palette).toBeNull();
  expect((await decodeShareHash(await encodeShareHash(booth.doc)))?.doc.filament.palette ?? null).toBeNull();
  booth.switchScene(first);
  expect(booth.doc.filament.palette).toBeNull();
  booth.dispose();
});
