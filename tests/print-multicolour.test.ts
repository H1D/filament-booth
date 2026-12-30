import { expect, test } from "vitest";
import { DEFAULT_SLICE } from "../src/document";
import { BEAD_WORD, packBeadWord, unpackBeadWord, type BeadMesh } from "../src/print";
import { PrintSession } from "../src/print/session";
import { gcodeSource, MINI_GCODE, recordingJob, zip } from "./support/print";

const START = `M83
G90
; CHANGE_LAYER
G1 Z0.2
; FEATURE: Outer wall
; LINE_WIDTH: 0.42
G1 X10 Y10 F6000`;

const SPARSE = `; filament_colour = #333333;#FF0055FF;;#017AF6
; filament_type = PETG;PLA;;PLA
; filament_settings_id = "Unused";"Basic; blue";;"PLA Silk"
${START}
    T3 ; start with the fourth spool
T1000
G1 X20 E0.3
T255
T1
G1 X30 E0.3
; FEATURE: Prime tower
T0
G1 X90 E2
; FEATURE: Outer wall
T2
; FLUSH_START
G1 X105 E3
; FLUSH_END`;

function slotsOf(mesh: BeadMesh, hidden?: Uint8Array | null): number[] {
  const slots = new Set<number>();
  const slot = (i: number) => unpackBeadWord(mesh.word[mesh.index[i]], BEAD_WORD.slot);
  for (let i = 0; i < mesh.index.length; i += 3) {
    if (hidden?.[i / 3]) continue;
    const s = slot(i);
    if (slot(i + 1) !== s || slot(i + 2) !== s) throw new Error(`triangle ${i / 3} spans two filaments`);
    slots.add(s);
  }
  return [...slots];
}

test.each(["gcode", "gcode.3mf"])("keeps same-layer sparse tools in %s, excluding purge and tower", async (format) => {
  const source = format === "gcode" ? gcodeSource(SPARSE) : {
    kind: "gcode" as const, fileHash: "plate",
    file: new File([zip([{ name: "Metadata/plate_1.gcode", text: SPARSE, deflate: true }])], "plate.gcode.3mf"),
  };
  const session = new PrintSession(), job = recordingJob();
  const { sliced, mesh } = await session.open(source, DEFAULT_SLICE, job);
  expect(sliced.palette).toEqual([
    { tool: 1, colorHex: "#ff0055", name: "Basic; blue", type: "PLA" },
    { tool: 3, colorHex: "#017af6", name: "PLA Silk", type: "PLA" },
  ]);
  expect(mesh.bboxM.max[0]).toBeLessThan(0.011);
  expect(slotsOf(mesh)).toEqual([1, 0]);
  expect(slotsOf(await session.lite(job))).toEqual([1, 0]);
  expect(slotsOf(mesh, await session.hidden(job))).toEqual([1, 0]);
});

test("one visible tool keeps the original material even with multiple spools configured", async () => {
  const text = SPARSE.replace("T1\nG1 X30", "T3\nG1 X30");
  const { sliced, mesh } = await new PrintSession().open(gcodeSource(text), DEFAULT_SLICE, recordingJob());
  expect(sliced.palette).toBeUndefined();
  expect(slotsOf(mesh)).toEqual([0]);
});

test("the 3MF project fills gaps in the plate's filament colours", async () => {
  const project = JSON.stringify({ filament_colour: ["#888888", "#abcdef", "#000000", "#012345"] });
  const file = new File([zip([
    { name: "Metadata/plate_1.gcode", text: SPARSE.replace("#017AF6", ""), deflate: true },
    { name: "Metadata/project_settings.config", text: project, deflate: true },
  ])], "colours.gcode.3mf");
  const { sliced } = await new PrintSession().open({ kind: "gcode", file, fileHash: "colours" }, DEFAULT_SLICE, recordingJob());
  expect(sliced.palette?.map((s) => s.colorHex)).toEqual(["#ff0055", "#012345"]);
});

test("slot bits leave wall speed and top surface geometry unchanged", async () => {
  const open = async (text: string) => (await new PrintSession().open(gcodeSource(text), DEFAULT_SLICE, recordingJob())).mesh;
  const plain = await open(MINI_GCODE);
  const coloured = await open(MINI_GCODE.replaceAll("; FEATURE: Outer wall", "T1\n; FEATURE: Outer wall")
    .replaceAll("; FEATURE: Inner wall", "T0\n; FEATURE: Inner wall").replace("; FEATURE: Top surface", "T1\n; FEATURE: Top surface"));
  expect(slotsOf(coloured)).toEqual([1, 0]);
  expect(coloured.vRefMmS).toBe(plain.vRefMmS);
  expect(coloured.position).toEqual(plain.position);
  expect(coloured.normal).toEqual(plain.normal);
});

test("missing and invalid colours do not shift tool numbers or hide a later filament", async () => {
  const text = `${START}
G1 X15 E1
T1
; FEATURE: Inner wall
G1 X20 E1
T12
; FEATURE: Top surface
G1 X25 E1
; filament_colour = invalid;#D4AF37`;
  const { sliced, mesh } = await new PrintSession().open(gcodeSource(text), DEFAULT_SLICE, recordingJob());
  expect(sliced.palette?.map((s) => [s.tool, s.colorHex])).toEqual([[0, null], [1, "#d4af37"], [12, null]]);
  expect(new Set(slotsOf(mesh))).toEqual(new Set([0, 1, 2]));
});

test("eight visible colours fit in an exact float32 word and the ninth is reported", async () => {
  const word = Math.fround(packBeadWord(3, 2047, 255, 7));
  const { feature, layer, speed, slot } = BEAD_WORD;
  expect([feature, layer, speed, slot].map((field) => unpackBeadWord(word, field))).toEqual([3, 2047, 255, 7]);
  const colours = (n: number) => START + Array.from({ length: n }, (_, i) => `\nT${i}\nG1 X${20 + i} E1`).join("");
  const open = (n: number) => new PrintSession().open(gcodeSource(colours(n)), DEFAULT_SLICE, recordingJob());
  expect(slotsOf((await open(8)).mesh)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  await expect(open(9)).rejects.toThrow(/9 visible filaments.*up to 8/);
});

test("tool changes with parameters select the extruder without accepting lookalike commands", async () => {
  const text = `${START}
  T1 S1 L0 D0
G1 X15 E1
T0 P0 ; return to the first head
T2bad
G1 X20 E1
T1 S1 L0 D0
T255 S1
G1 X25 E1`;
  const { mesh, sliced } = await new PrintSession().open(gcodeSource(text), DEFAULT_SLICE, recordingJob());
  expect(sliced.palette?.map((s) => s.tool)).toEqual([0, 1]);
  expect(slotsOf(mesh)).toEqual([1, 0]);
});
