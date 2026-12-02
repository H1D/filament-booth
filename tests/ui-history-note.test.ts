import { expect, test } from "vitest";
import { applyLook } from "../src/edits";
import { stepHistory } from "../src/ui/history-note";
import { Ui } from "../src/ui/store";
import { boothWith } from "./ui-fixtures";

test("Undo and Redo of a look name the look, not the several sections it rewrote", () => {
  const { booth } = boothWith();
  const ui = new Ui();
  booth.update(applyLook("dark"));
  stepHistory(booth, ui, "undo");
  expect(ui.state.get().toast?.text).toBe("Undid the switch to Dark. Back to Studio.");
  stepHistory(booth, ui, "redo");
  expect(ui.state.get().toast?.text).toBe("Redid the switch to Dark.");
});

test("Undo of a change in one section names that section", () => {
  const { booth } = boothWith();
  const ui = new Ui();
  booth.update((d) => { d.output.samples = 128; });
  stepHistory(booth, ui, "undo");
  expect(ui.state.get().toast?.text).toBe("Undid a change in Photo settings.");
});

test("Undo of a change wider than a look (Reset everything) is not called a switch of look", () => {
  const { booth } = boothWith();
  const ui = new Ui();
  booth.update(applyLook("dark"));
  booth.update((d) => { d.output.samples = 128; d.filament.gloss = 0.9; });
  booth.update((d) => { d.lookBase = "studio"; d.output.samples = 32; d.filament.gloss = 0.5; });
  stepHistory(booth, ui, "undo");
  expect(ui.state.get().toast?.text).not.toMatch(/switch/);
});
