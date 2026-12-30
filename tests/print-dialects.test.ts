/**
 * Files from other slicers and model formats. The cube fixtures are an 8 x 8 x 1 mm box sliced
 * at 0.2 mm by CuraEngine 5.14 (Creality Ender-3 profile) and PrusaSlicer 2.9.2, as text, as
 * binary G-code (heatshrunk and MeatPacked) and as a project 3MF. The shared-mesh 3MF is
 * OrcaSlicer's own test file (tests/data/test_3mf).
 */
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { DEFAULT_SLICE } from "../src/document";
import { gcodeFromBgcode, isBgcode, unHeatshrink } from "../src/print/bgcode";
import { parse } from "../src/print/gcode";
import { readHeader } from "../src/print/header";
import { PrintSession } from "../src/print/session";
import { stlFromObj, triangleSoup } from "../src/print/stl";
import { hasGcode, sliceInputFrom3mf } from "../src/print/threemf";
import { shownRuns } from "../src/print/toolpath";
import { gcodeSource, recordingJob, zip } from "./support/print";

const fixture = (name: string): Buffer => readFileSync(new URL(`fixtures/${name}`, import.meta.url));
const bufferOf = (b: Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const CURA = fixture("cube-cura.gcode").toString();
const PRUSA = fixture("cube-prusa.gcode").toString();

/** Width, extent and triangle count of a binary STL. */
function shape(stl: ArrayBuffer): { triangles: number; size: number[] } {
  const s = triangleSoup(stl), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < s.length; i++) { lo[i % 3] = Math.min(lo[i % 3], s[i]); hi[i % 3] = Math.max(hi[i % 3], s[i]); }
  return { triangles: s.length / 9, size: hi.map((h, k) => +(h - lo[k]).toFixed(3)) };
}

const features = (text: string, H = 0.2): Set<string | null> => new Set(parse(text, H).runs.map((r) => r.feat));

describe("Cura G-code", () => {
  const tp = parse(CURA, 0.2);

  test("reads ;LAYER: markers, ;TYPE: names and absolute extrusion", () => {
    expect(new Set(tp.runs.filter((r) => r.feat !== null).map((r) => r.layer))).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(features(CURA)).toEqual(new Set([null, "Skirt", "Outer wall", "Inner wall", "Solid infill"]));
    const widths = tp.runs.filter((r) => r.feat === "Outer wall").flatMap((r) => r.w.slice(1));
    expect(Math.min(...widths)).toBeGreaterThan(0.4);
    expect(Math.max(...widths)).toBeLessThan(0.5); // E counted from G92 E0, not from the start of the print
  });

  test("takes the print time from ;TIME: and the layer height from ;Layer height:", () => {
    expect(tp.layerTime.reduce((s, t) => s + t, 0)).toBeCloseTo(90, 6);
    expect(readHeader(CURA).layerHeightMm).toBe(0.2);
  });

  test("keeps its outer walls, and tells its skins apart by what lies above them", () => {
    const shown = new Set(shownRuns(parse(CURA, 0.2)).map((r) => r.feat));
    expect(shown).toEqual(new Set(["Outer wall", "Inner wall", "Bottom surface", "Top surface"]));
  });

  test("a single wall keeps every layer's outer wall, though wider than an Orca outer wall", () => {
    const oneWall = parse(CURA.replaceAll(";TYPE:WALL-INNER", ";TYPE:WALL-OUTER"), 0.2);
    const walls = oneWall.runs.filter((r) => r.feat === "Outer wall").length;
    expect(walls).toBe(10);
    expect(shownRuns(oneWall).filter((r) => r.feat === "Outer wall")).toHaveLength(walls);
  });

  test("opens as a part", async () => {
    const loaded = await new PrintSession().open(gcodeSource(CURA, "cube.gcode"), DEFAULT_SLICE, recordingJob());
    expect(loaded.sliced.layerHeightMm).toBe(0.2);
    expect(loaded.mesh.tris).toBeGreaterThan(1000);
  });

  test("refuses a first layer of another height, which the bead model cannot place", async () => {
    const thin = CURA.replace(";Layer height: 0.2", ";Layer height: 0.1");
    await expect(new PrintSession().open(gcodeSource(thin), DEFAULT_SLICE, recordingJob())).rejects.toThrow(/only even layers .* first 0\.2 mm/);
  });
});

describe("PrusaSlicer G-code", () => {
  test("reads ;LAYER_CHANGE, ;WIDTH: and PrusaSlicer's feature names", () => {
    const tp = parse(PRUSA, 0.2);
    expect(Math.max(...tp.runs.map((r) => r.layer))).toBe(4);
    expect(features(PRUSA)).toEqual(new Set(["Skirt", "Outer wall", "Inner wall", "Solid infill", "Top surface"]));
    expect(tp.widthTagged).toBe(true);
    expect(tp.layerTime.reduce((s, t) => s + t, 0)).toBeCloseTo(57, 6); // "estimated printing time (normal mode) = 57s"
  });

  test("reads its settings from the config block at the end of the file", () => {
    const long = PRUSA.replace("; prusaslicer_config = begin", `${";\n".repeat(3e6)}; prusaslicer_config = begin`); // moves of a large print
    expect(readHeader(long.replace("; layer_height = 0.2", "; layer_height = 0.25")).layerHeightMm).toBe(0.25);
    const { settings } = readHeader(PRUSA);
    expect(settings).toMatchObject({ layerHeight: 0.2, wallCount: 3, topShellLayers: 3, seamPosition: "aligned" });
  });

  test("shows the bottom skins, which it tags as plain solid infill", () => {
    const shown = new Set(shownRuns(parse(PRUSA, 0.2)).map((r) => r.feat));
    expect(shown).toContain("Bottom surface");
  });
});

describe("PrusaSlicer binary G-code", () => {
  const bin = bufferOf(fixture("cube-prusa.bgcode"));
  const moves = (text: string): string[] => text.split("\n").filter((l) => /^(G|M|;TYPE|;WIDTH|;LAYER_CHANGE)/.test(l)).map((l) => l.replace(/\s*;.*$/, "").trim() || l);

  test("decodes to the same moves the text export holds", async () => {
    expect(isBgcode(bin)).toBe(true);
    const text = await gcodeFromBgcode(bin);
    expect(moves(text)).toEqual(moves(PRUSA));
    expect(readHeader(text).layerHeightMm).toBe(0.2);
  });

  test("opens as a part", async () => {
    const source = { kind: "gcode", file: new File([bin], "cube.bgcode"), fileHash: "bgcode" } as const;
    const loaded = await new PrintSession().open(source, DEFAULT_SLICE, recordingJob());
    expect(loaded.mesh.tris).toBeGreaterThan(1000);
  });

  test("a truncated file is reported as corrupt", async () => {
    await expect(gcodeFromBgcode(bin.slice(0, bin.byteLength - 100))).rejects.toThrow(/corrupt binary G-code \(truncated block\)/);
  });

  test("heatshrink copies back references that overlap their own output", () => {
    // literal 'a' (1 01100001), then back 1 count 4 (0 00000000000 0011): "aaaaa"
    const bits = "101100001" + "0" + "00000000000" + "0011";
    const bytes = Uint8Array.from(bits.padEnd(32, "0").match(/.{8}/g) ?? [], (b) => parseInt(b, 2));
    expect(new TextDecoder().decode(unHeatshrink(bytes, 11, 4, 5))).toBe("aaaaa");
  });
});

describe("3MF models", () => {
  async function plainStl(buf: ArrayBuffer): Promise<ArrayBuffer> {
    const stl = await sliceInputFrom3mf(buf);
    if (!stl) throw new Error("expected plain STL");
    return stl;
  }

  test("a PrusaSlicer project holds no G-code, and gives its mesh as placed", async () => {
    const buf = bufferOf(fixture("cube-prusa.3mf"));
    expect(hasGcode(buf)).toBe(false);
    expect(shape(await plainStl(buf))).toEqual({ triangles: 12, size: [8, 8, 1] });
  });

  test("components are transformed, scaled and repeated", async () => {
    // four copies of a 2 x 4 x 1 box: two turned on X, one stretched to 4 mm, one plain
    expect(shape(await plainStl(bufferOf(fixture("orca-shared-mesh-components.3mf"))))).toEqual({ triangles: 48, size: [82, 5, 4] });
  });

  test("Bambu / Orca projects keep their meshes in other model files, in other units", async () => {
    const box = `<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="7" type="model"><mesh><vertices>
      <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="2" z="0"/><vertex x="0" y="0" z="3"/>
      </vertices><triangles><triangle v1="0" v2="1" v3="2"/><triangle v1="0" v2="1" v3="3"/></triangles></mesh></object></resources></model>`;
    const root = `<model unit="centimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">
      <resources><object id="1" type="model"><components><component p:path="/3D/Objects/part_1.model" objectid="7" transform="1 0 0 0 1 0 0 0 1 5 0 0"/></components></object>
      <object id="2" type="support"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="90" y="0" z="0"/><vertex x="0" y="90" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources>
      <build><item objectid="1" transform="2 0 0 0 1 0 0 0 1 0 0 0"/><item objectid="1" printable="0"/><item objectid="2"/></build></model>`;
    const rels = `<Relationships><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
    const buf = zip([
      { name: "_rels/.rels", text: rels, deflate: false },
      { name: "3D/3dmodel.model", text: root, deflate: true },
      { name: "3D/Objects/part_1.model", text: box, deflate: true },
    ]);
    expect(shape(await plainStl(buf))).toEqual({ triangles: 2, size: [20, 20, 30] });
  });

  test("a transform is in its own file's unit, and a mirrored one keeps the faces outward", async () => {
    const tri = `<model unit="centimeter"><resources><object id="1"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>
      <triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>`;
    const root = `<model unit="millimeter"><resources><object id="2"><components><component p:path="/3D/tri.model" objectid="1" transform="-1 0 0 0 1 0 0 0 1 5 0 0"/></components></object></resources>
      <build><item objectid="2"/></build></model>`;
    const soup = triangleSoup(await plainStl(zip([{ name: "3D/3dmodel.model", text: root, deflate: false }, { name: "3D/tri.model", text: tri, deflate: false }])));
    expect(Math.max(...[soup[0], soup[3], soup[6]])).toBeCloseTo(5); // 5 mm, not 5 cm
    const [ax, ay, , bx, by, , cx, cy] = soup;
    expect((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)).toBeGreaterThan(0); // still facing +z
  });

  test("a 3MF holding a sliced plate is G-code", () => {
    expect(hasGcode(zip([{ name: "Metadata/plate_1.gcode", text: "G1 X0", deflate: true }]))).toBe(true);
  });
});

describe("OBJ models", () => {
  test("polygons become fans, with relative and slashed indices", () => {
    const obj = "# quad and a triangle\nv 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nv 0 0 5\nf 1/1/1 2/2/2 3/3/3 4/4/4\nf -5 -4 -1\n";
    expect(shape(stlFromObj(obj))).toEqual({ triangles: 3, size: [10, 10, 5] });
  });

  test("an OBJ without faces is refused", () => {
    expect(() => stlFromObj("v 0 0 0\n")).toThrow(/no faces/);
  });
});
