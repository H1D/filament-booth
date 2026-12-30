import { checkFacetPaint } from "@muon3d/slicer-engine-protocol";
import { expect, test } from "vitest";
import { gcodeFrom3mf, projectFrom3mf, sliceInputFrom3mf } from "../src/print/threemf";
import { zip } from "./support/print";

const entry = (name: string, text: string) => ({ name, text, deflate: true });
const project = entry("Metadata/project_settings.config", JSON.stringify({
  filament_colour: ["#990000FF", "#008800", "#000077"],
  filament_settings_id: ["Bambu PLA Silk", "Generic PETG", "Matte"],
  filament_type: ["PLA", "PETG", "PLA"],
}));

function paintedPart(code: string, scale = 1, metadata = project): ArrayBuffer {
  const mesh = (id: number, tag = "") => `<object id="${id}"><mesh><vertices>
    <vertex x="0" y="0" z="0"/><vertex x="8" y="0" z="0"/><vertex x="0" y="8" z="0"/>
    </vertices><triangles><triangle v1="0" v2="1" v3="2" ${tag}/></triangles></mesh></object>`;
  return zip([
    entry("3D/3dmodel.model", `<model><resources><object id="1"><components>
      <component p:path="/3D/Objects/part.model" objectid="11"/>
      <component p:path="/3D/Objects/part.model" objectid="12" transform="${scale} 0 0 0 1 0 0 0 1 0 0 3"/>
      <component p:path="/3D/Objects/part.model" objectid="13"/>
      <component p:path="/3D/Objects/part.model" objectid="14"/>
      </components></object></resources><build><item objectid="1"/></build></model>`),
    entry("3D/Objects/part.model", `<model><resources>${mesh(11)}${mesh(12, `paint_color="${code}"`)}${mesh(13)}${mesh(14)}</resources></model>`),
    entry("Metadata/model_settings.config", `<config><object id="1">
      <metadata key="extruder" value="2"/>
      <part id="11" subtype="normal_part"><metadata key="extruder" value="1"/></part>
      <part id="12" subtype="normal_part"><metadata key="extruder" value="0"/></part>
      <part id="13" subtype="support_blocker"></part>
      <part id="14" subtype="normal_part"><metadata key="extruder" value="3"/></part>
      </object></config>`),
    metadata,
  ]);
}

test("Orca paint and part assignments follow the transformed mesh when components are combined", async () => {
  // 0C is spool 3, 0 inherits spool 2 and 1 splits the triangle in two.
  const source = paintedPart("0C01");
  expect(await sliceInputFrom3mf(source)).toBeNull();
  const { positions, paint } = await projectFrom3mf(source);
  expect(positions.length).toBe(27);
  expect(positions[11]).toBe(3);
  expect(paint?.palette).toEqual([
    { tool: 0, colorHex: "#990000", name: "Bambu PLA Silk", type: "PLA" },
    { tool: 1, colorHex: "#008800", name: "Generic PETG", type: "PETG" },
    { tool: 2, colorHex: "#000077", name: "Matte", type: "PLA" },
  ]);
  expect(paint?.filaments).toEqual({ triangles: Uint32Array.of(1, 2), codes: "0C810C", ends: Uint32Array.of(4, 6) });
  expect(checkFacetPaint(paint!.filaments, positions.length / 9)).toBeNull();
});

test("a missing or malformed colour stays unset without shifting a later spool or its finish", async () => {
  const metadata = entry("Metadata/project_settings.config", JSON.stringify({
    filament_colour: ["not a colour", null, "#456ABC"],
    filament_type: ["PLA", "PETG"],
    filament_settings_id: ["Bambu PLA Silk", "", "PLA Matte"],
  }));
  const { paint } = await projectFrom3mf(paintedPart("8", 1, metadata));
  expect(paint?.palette).toEqual([
    { tool: 0, colorHex: null, type: "PLA", name: "Bambu PLA Silk" },
    { tool: 1, colorHex: null, type: "PETG", name: null },
    { tool: 2, colorHex: "#456abc", type: null, name: "PLA Matte" },
  ]);
});

test("incomplete paint trees fail before they reach the engine", async () => {
  await expect(projectFrom3mf(paintedPart("81"))).rejects.toThrow(/invalid .3mf filament paint/);
});

test("mirror preserves solid paint and reports split paint whose corners would be swapped", async () => {
  expect((await projectFrom3mf(paintedPart("8", -1))).paint?.filaments.codes).toBe("80C");
  await expect(projectFrom3mf(paintedPart("481", -1))).rejects.toThrow(/mirrored.*gcode.3mf/);
});

test("a sliced 3MF supplements the project palette using only the selected plate's one-based slots", async () => {
  const source = zip([
    entry("Metadata/plate_10.gcode", "T2"),
    entry("Metadata/plate_2.gcode", "T1"),
    project,
    entry("Metadata/slice_info.config", `<config>
      <plate><metadata key="index" value="10"/><filament id="1" color="#FF00FF"/></plate>
      <plate><metadata key="index" value="2"/><filament id="2" color="#FFFF00"/><filament id="5" type="PETG" color="#1288FF"/></plate>
      </config>`),
  ]);
  const { text, palette } = await gcodeFrom3mf(source);
  expect(text).toBe("T1");
  expect(palette[4].type).toBe("PETG");
  expect(palette.map((s) => s.colorHex)).toEqual(["#990000", "#ffff00", "#000077", undefined, "#1288ff"]);
});

test("shared meshes keep their own filaments and modifier flags for each assembly instance", async () => {
  const component = (x: number) => `<component p:path="/3D/Objects/shared.model" objectid="1"
    transform="1 0 0 0 1 0 0 0 1 ${x} 0 0"/>`;
  const source = zip([
    entry("3D/3dmodel.model", `<model><resources><object id="1"><components>
      ${component(0)}${component(10)}${component(20)}
      </components></object></resources><build><item objectid="1"/>
      <item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 0 0"/></build></model>`),
    entry("3D/Objects/shared.model", `<model><resources><object id="1"><mesh><vertices>
      <vertex x="0" y="0" z="0"/><vertex x="8" y="0" z="0"/><vertex x="0" y="8" z="0"/>
      </vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object></resources></model>`),
    entry("Metadata/model_settings.config", `<config><object id="1">
      <part id="1" subtype="normal_part"><metadata key="extruder" value="1"/></part>
      <part id="1" subtype="normal_part"><metadata key="extruder" value="2"/></part>
      <part id="1" subtype="modifier_part"></part>
      </object></config>`),
    project,
  ]);
  const { positions, paint } = await projectFrom3mf(source);
  expect([...positions.filter((_, i) => i % 9 === 0)]).toEqual([0, 10, 50, 60]);
  expect(paint?.filaments).toEqual({ triangles: Uint32Array.of(1, 3), codes: "88", ends: Uint32Array.of(1, 2) });
});
