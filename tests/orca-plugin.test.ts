// The OrcaSlicer plugin (packages/orca-plugin/filament_booth_any.py), run with the system python3
// under a stand-in for OrcaSlicer 2.5.3's `orca` module (fixtures/orca_harness.py). The booth's side
// of the same messages is tests/orca-link.test.ts.
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";

const PLUGIN = join(__dirname, "../packages/orca-plugin/filament_booth_any.py");
const HARNESS = join(__dirname, "fixtures/orca_harness.py");
const python = spawnSync("python3", ["--version"]).status === 0;

type Message = { type: string; [key: string]: unknown };
let run: Record<string, unknown> & {
  after_slice: Message[]; second: Message; edited: Message[]; edited_again: Message[]; other_plate: Message[]; back_to_plate: Message[];
  cancelled: Message[]; new_project: Message[]; saved: Message[]; saved_again: Message[]; save_out_of_order: Message[];
  save_odd_name: Message[]; save_no_pictures: Message[]; home: string; reveal: Message[]; reveal_other: Message[];
};

describe.skipIf(!python)("Filament booth plugin in OrcaSlicer", () => {
  beforeAll(() => {
    const out = spawnSync("python3", ["-I", HARNESS, PLUGIN, mkdtempSync(join(tmpdir(), "orca-plugin-"))], { encoding: "utf8", timeout: 60_000 });
    if (out.status !== 0) throw new Error(out.stderr);
    run = JSON.parse(out.stdout) as typeof run;
  }, 60_000);

  test("asks once to read OrcaSlicer's sliced G-code and write to Pictures, and for a thread; no network", () => {
    const p = run.permissions as Record<string, unknown>;
    expect(p.fs_read).toEqual([expect.stringMatching(/orcaslicer_\d+[/\\]orcaslicer_model[/\\]\*$/)]);
    expect(p.fs_readwrite).toEqual([join(run.home, "Pictures", "*")]);
    expect(p.threading).toBe(true);
    expect(p).not.toHaveProperty("network");
  });

  test("is a Photo tab with an icon, which opens the booth (or a local one, never another scheme)", () => {
    expect(run.name).toBe("Photo");
    expect(run.icon).toEqual({ in_storage: true, svg: true });
    expect(run.ui).toContain('role="status">Opening Filament booth');
    expect(run.ui).toContain('location.replace("https://booth.artems.net/?orca=1")');
    expect(run.ui_dev).toContain('location.replace("http://127.0.0.1:5173/?orca=1")');
    expect(run.ui_bad).toContain('location.replace("https://booth.artems.net/?orca=1")');
  });

  test("offers nothing before a slice, then each slice OrcaSlicer finishes, in the filament it starts with", () => {
    expect(run.hello_before).toEqual([{ type: "state", phase: "none" }]);
    expect(run.after_slice[0]).toEqual({ type: "state", phase: "slicing" });
    expect(run.after_slice[1]).toMatchObject({
      type: "state", phase: "ready",
      // Slot 2: Bambu's T1000 and T255 name no slot. Unsaved, the slice takes the object's name.
      gcode: { name: "3DBenchy", filament: { preset: "pla-silk", colour: "#d4af37", name: "Bambu PLA Silk+" } },
    });
    expect(run.second).toMatchObject({ gcode: { name: "Boats", filament: { preset: "petg-basic", colour: "#00ae42" } } });
  });

  test("hands the G-code over whole, in pieces in order; an unknown or vanished slice says so", () => {
    expect(run.fetch).toEqual({ seqs: [0, 1, 2], lasts: [false, false, true], whole: true, other: [] });
    expect(run.fetch_unknown).toEqual([expect.objectContaining({ type: "fetch-failed", id: "nope" })]);
    expect(run.fetch_gone).toEqual([expect.objectContaining({ type: "fetch-failed", message: expect.stringMatching(/Slice the plate again/) })]);
    expect(run.binary_offer).toMatchObject({ binary: true });
    expect(run.binary_whole).toBe(true);
  });

  test("an edit or another plate makes the slice stale, once; back on its plate it is ready again", () => {
    expect(run.edited).toEqual([expect.objectContaining({ phase: "stale" })]);
    expect(run.edited[0].gcode).not.toHaveProperty("changed");
    expect(run.edited_again).toEqual([]);
    expect(run.other_plate).toEqual([expect.objectContaining({ phase: "stale" })]);
    expect(run.back_to_plate).toEqual([expect.objectContaining({ phase: "ready" })]);
  });

  test("a cancelled slice keeps the last one as stale; a new project clears it", () => {
    expect(run.cancelled.map((m) => m.phase)).toEqual(["slicing", "stale"]);
    expect(run.new_project).toEqual([{ type: "state", phase: "none" }]);
  });

  test("saves photos into Pictures under a free name, refuses damaged ones, and never leaves the folder", () => {
    expect(run.saved).toEqual([{ type: "saved", id: "s1", path: join(run.home, "Pictures", "3DBenchy_20261208.png") }]);
    expect(run.saved_again[0].path).toBe(join(run.home, "Pictures", "3DBenchy_20261208 2.png"));
    expect(run.saved_bytes).toBe(true);
    expect(run.save_out_of_order[0]).toMatchObject({ type: "save-failed", message: "pieces of the photo arrived out of order" });
    expect(run.save_odd_name[0].path).toBe(join(run.home, "Pictures", "passwd.png"));
    expect(run.pictures).toEqual(["3DBenchy_20261208 2.png", "3DBenchy_20261208.png", "passwd.png"]);
    expect(run.save_no_pictures[0].path).toMatch(/storage[/\\]photos[/\\]y\.png$/);
  });

  test("shows a photo it saved in Finder, Explorer or its folder, and nothing else", () => {
    expect(run.reveal).toEqual([{ type: "revealed", id: "r1" }]);
    expect(run.reveal_other).toEqual([expect.objectContaining({ type: "reveal-failed", id: "r2" })]);
    expect(run.reveal_started).toHaveLength(1); // the file manager started once, for the saved photo only
    expect(run.reveal_commands).toEqual([["open", "-R", "/p/a.png"], ["explorer", "/select,/p/a.png"], ["xdg-open", "/p"]]);
  });

  test("reads Orca's settings and names as OrcaSlicer writes them", () => {
    expect(run.split).toEqual([["#FF0000", "#00FF00"], ["Hook", "My hook"], ["PLA, Silk", "Other"], [], []]);
    expect(run.presets).toEqual(["pla-silk", "pla-matte", "petg-basic", "pla-basic"]);
    expect(run.names).toEqual(["Boats", "Model", "3DBenchy", "Plate", "a b c"]);
  });
});
