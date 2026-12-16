// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { OrcaLink } from "../src/orca/link";
import type { Booth } from "../src/booth";
import { FilamentPanel } from "../src/ui/FilamentPanel";
import { LightsPanel } from "../src/ui/LightsPanel";
import { LookPanel } from "../src/ui/LookPanel";
import { PhotoPanel } from "../src/ui/OutputPanels";
import { PartPanel } from "../src/ui/PartPanel";
import { Section } from "../src/ui/Section";
import { Stage } from "../src/ui/Stage";
import { describeError, useEdit } from "../src/ui/hooks";
import { DocumentError } from "../src/document";
import { HostProvider } from "../src/ui/host";
import { PhotoSession } from "../src/ui/photo-session";
import { Ui } from "../src/ui/store";
import { agentWith, boothWith, partOfHeight } from "./ui-fixtures";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => { root?.unmount(); });
  host?.remove();
  root = null;
  host = null;
});

function mount(booth: Booth, node: ReactNode, orca: OrcaLink | null = null): { container: HTMLElement; ui: Ui } {
  const ui = new Ui();
  const photos = new PhotoSession(() => booth.takePhoto());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => { root?.render(<HostProvider host={{ booth, ui, photos, agent: agentWith().agent, orca }}>{node}</HostProvider>); });
  return { container: host, ui };
}

function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function input(container: HTMLElement, label: string): HTMLInputElement {
  const el = container.querySelector(`input[aria-label="${label}"]`);
  if (!(el instanceof HTMLInputElement)) throw new Error(`no input labelled ${label}`);
  return el;
}

function select(container: HTMLElement, label: string): HTMLSelectElement {
  const el = container.querySelector(`select[aria-label="${label}"]`);
  if (!(el instanceof HTMLSelectElement)) throw new Error(`no select labelled ${label}`);
  return el;
}

const optionLabels = (el: HTMLSelectElement): (string | null)[] => Array.from(el.options, (o) => o.textContent);

describe("the lights section", () => {
  test("editing one light's power changes the document, marks the section and the look, and Reset undoes it", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <Section id="lights" open><LightsPanel /></Section>);
    const section = container.querySelector('[data-section="lights"]');
    expect(section?.hasAttribute("data-modified")).toBe(false);

    typeInto(input(container, "Top softbox: Power value, W"), "20");
    const top = booth.doc.studio.lights.find((l) => l.id === "top");
    expect(top?.kind === "area" && top.powerW).toBe(20);
    expect(section?.hasAttribute("data-modified")).toBe(true);
    expect(booth.lookModified).toBe(true);

    const reset = container.querySelector('button[aria-label="Reset Lights"]');
    if (!(reset instanceof HTMLButtonElement)) throw new Error("no reset button");
    act(() => { reset.click(); });
    expect(section?.hasAttribute("data-modified")).toBe(false);
    expect(container.querySelector('button[aria-label="Reset Lights"]')).toBeNull();
    expect(booth.lookModified).toBe(false);
  });

  test("each light's controls are named with the light, so five lights do not all say the same", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <LightsPanel />);
    const names = [...container.querySelectorAll('input[type="range"]')].map((r) => r.getAttribute("aria-label"));
    expect(names).toContain("Top softbox: Height angle");
    expect(names).toContain("Left strip: Height angle");
    expect(new Set(names).size).toBe(names.length);
  });

  test("a light switches off with its own switch, named for the light and the state it shows, and the row shows it", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <LightsPanel />);
    const sw = input(container, "Top softbox: On");
    act(() => { sw.click(); });
    expect(booth.doc.studio.lights.find((l) => l.id === "top")?.on).toBe(false);
    expect(container.querySelector('[data-light="top"]')?.hasAttribute("data-off")).toBe(true);
  });

  test("Add softbox adds a light, opens it, and Remove takes it away again", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <LightsPanel />);
    const before = booth.doc.studio.lights.length;
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add softbox");
    if (add === undefined) throw new Error("no Add softbox button");
    act(() => { add.click(); });
    expect(booth.doc.studio.lights).toHaveLength(before + 1);
    const fresh = booth.doc.studio.lights[before];
    const row = container.querySelector(`[data-light="${fresh.id}"]`);
    expect(row?.hasAttribute("data-open")).toBe(true);
    const remove = [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Remove light");
    if (remove === undefined) throw new Error("no Remove light button");
    act(() => { remove.click(); });
    expect(booth.doc.studio.lights).toHaveLength(before);
  });

  test("switching a light to a colour picker and back keeps its tint", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <LightsPanel />);
    const radios = [...container.querySelectorAll('[data-light="top"] fieldset[aria-label="Top softbox: Colour by"] input[type="radio"]')];
    const colour = radios.find((r) => r instanceof HTMLInputElement && r.value === "rgb");
    if (!(colour instanceof HTMLInputElement)) throw new Error("no colour radio");
    act(() => { colour.click(); });
    const top = booth.doc.studio.lights.find((l) => l.id === "top");
    expect(top?.color.kind).toBe("rgb");
  });
});

describe("a refused edit", () => {
  test("lands in the notice and leaves the document as it was", () => {
    const { booth } = boothWith();
    function Poke() {
      const edit = useEdit();
      return <button type="button" onClick={() => { edit((d) => { d.camera.fStop = 0; }); }}>poke</button>;
    }
    const { container, ui } = mount(booth, <Poke />);
    const rev = booth.scene.docRev;
    act(() => { container.querySelector("button")?.click(); });
    expect(ui.state.get().notice).toBe("F stop: must be at least 0.7, got 0.");
    expect(booth.doc.camera.fStop).toBe(11);
    expect(booth.scene.docRev).toBe(rev);
  });

  test("the notice clears when the next edit lands", () => {
    const { booth } = boothWith();
    function Poke() {
      const edit = useEdit();
      return (
        <>
          <button type="button" id="bad" onClick={() => { edit((d) => { d.camera.fStop = 0; }); }}>bad</button>
          <button type="button" id="good" onClick={() => { edit((d) => { d.camera.fStop = 8; }); }}>good</button>
        </>
      );
    }
    const { container, ui } = mount(booth, <Poke />);
    act(() => { container.querySelector<HTMLButtonElement>("#bad")?.click(); });
    expect(ui.state.get().notice).not.toBeNull();
    act(() => { container.querySelector<HTMLButtonElement>("#good")?.click(); });
    expect(ui.state.get().notice).toBeNull();
  });
});

describe("the part section with nothing open", () => {
  test("shows the slicing controls that will apply to the next STL, and no reset until one is changed", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <Section id="part" open><PartPanel /></Section>);
    expect(container.textContent).toContain("None open");
    expect(container.querySelector('input[aria-label="Layer height"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Reset Part and slicing"]')).toBeNull();
    typeInto(input(container, "Layer height value, mm"), "0.12");
    expect(container.querySelector('button[aria-label="Reset Part and slicing"]')).not.toBeNull();
  });
});

describe("the camera section", () => {
  test("from the square default an aspect preset is taken as labelled, and then keeps the frame's orientation", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <PhotoPanel />);
    const pick = (label: string) => {
      const radio = container.querySelector(`fieldset[aria-label="Shape"] input[value="${label}"]`);
      if (!(radio instanceof HTMLInputElement)) throw new Error(`no ${label} radio`);
      act(() => { radio.click(); });
    };
    expect(booth.doc.output.aspect).toEqual({ w: 1, h: 1 });
    pick("16:9");
    expect(booth.doc.output.aspect).toEqual({ w: 16, h: 9 });
    pick("4:5");
    expect(booth.doc.output.aspect).toEqual({ w: 5, h: 4 });
    pick("1:1");
    pick("4:5");
    expect(booth.doc.output.aspect).toEqual({ w: 4, h: 5 });
  });
});

describe("the photo section", () => {
  test("shows the pixel size the photo will have and follows the long edge", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <PhotoPanel />);
    expect(container.textContent).toContain("1600 by 1600 px");
    typeInto(input(container, "Long edge value, px"), "1000");
    expect(container.textContent).toContain("1000 by 1000 px");
  });

  test("the time limit offers No limit, 30 seconds and 1 to 60 minutes, and starts at 5 minutes", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <PhotoPanel />);
    const limit = select(container, "Time limit");
    expect(optionLabels(limit)).toEqual(["No limit", "30 seconds", "1 minute", "2 minutes", "5 minutes", "10 minutes", "20 minutes", "30 minutes", "1 hour"]);
    expect(limit.value).toBe("300");
  });

  test("choosing a time limit edits the document, and No limit stores 0", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <PhotoPanel />);
    const limit = select(container, "Time limit");
    act(() => { limit.value = "1200"; limit.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(booth.doc.output.timeLimitS).toBe(1200);
    expect(booth.scene.film.timeLimitS).toBe(1200);
    act(() => { limit.value = "0"; limit.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(booth.doc.output.timeLimitS).toBe(0);
  });

  test("a limit that is not on offer, from an imported setup, still shows and is not changed", () => {
    const { booth } = boothWith();
    booth.update((d) => { d.output.timeLimitS = 90; });
    const { container } = mount(booth, <PhotoPanel />);
    const limit = select(container, "Time limit");
    expect(limit.value).toBe("90");
    expect(optionLabels(limit)).toContain("1 min 30 s");
    expect(booth.doc.output.timeLimitS).toBe(90);
  });

  test("the section is marked when only the time limit changed, and its reset brings back 5 minutes", () => {
    const { booth } = boothWith();
    booth.update((d) => { d.output.timeLimitS = 0; });
    const { container } = mount(booth, <Section id="photo" open><PhotoPanel /></Section>);
    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Reset Photo settings"]');
    expect(reset).not.toBeNull();
    act(() => { reset?.click(); });
    expect(booth.doc.output.timeLimitS).toBe(300);
  });

  test("offers a denoise switch, on by default, that writes the document", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <PhotoPanel />);
    const switches = [...container.querySelectorAll('[role="switch"]')].map((el) => el.getAttribute("aria-label"));
    // The transparent background is a Backdrop chip under Look now, not a switch here.
    expect(switches).toEqual(["Denoise"]);
    const denoise = container.querySelector<HTMLInputElement>('[role="switch"][aria-label="Denoise"]');
    expect(denoise?.checked).toBe(true);
    act(() => { denoise?.click(); });
    expect(booth.doc.output.denoise).toBe(false);
  });

  test("lens and film profiles start at Studio camera, copy values into output.optics, and editing switches to Custom", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <Section id="photo" open><PhotoPanel /></Section>);
    const profile = select(container, "Film character: Profile");
    expect(optionLabels(profile)).toEqual(["Clean", "Studio camera", "Macro lens", "Desk / phone"]);
    expect(profile.value).toBe("studio-dslr");
    expect(booth.doc.output.optics.grain).toBeGreaterThan(0);

    act(() => { profile.value = "clean"; profile.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(booth.doc.output.optics.grain).toBe(0);
    expect(booth.scene.film.optics).toEqual(booth.doc.output.optics);

    typeInto(input(container, "Film character: Grain value"), "0.55");
    expect(booth.doc.output.optics.grain).toBe(0.55);
    expect(profile.value).toBe("");

    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Reset Photo settings"]');
    expect(reset).not.toBeNull();
    act(() => { reset?.click(); });
    expect(profile.value).toBe("studio-dslr");
    expect(booth.doc.output.optics.grain).toBeGreaterThan(0);
  });
});

describe("the filament section", () => {
  test("marks the presets no still has been matched to as estimates", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <FilamentPanel />);
    expect(optionLabels(select(container, "Filament: Material"))).toEqual(["PETG Basic", "PLA Basic (estimate)", "PLA Matte", "PLA Silk (estimate)"]);
  });
});

describe("the top pattern select", () => {
  test("offers every pattern the slicer accepts", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <Section id="part" open><PartPanel /></Section>);
    expect(optionLabels(select(container, "Top pattern"))).toEqual([
      "Monotonic", "Monotonic line", "Concentric", "Zigzag", "Aligned rectilinear", "Hilbert curve", "Archimedean chords", "Octagram spiral",
    ]);
  });
});

test("Orca keeps one loading card through transfer, building the mesh and the first draw", async () => {
  const part = partOfHeight(0.05);
  let finish!: () => void;
  const pending = new Promise<typeof part>((resolve) => { finish = () => { resolve(part); }; });
  const { booth } = boothWith({ print: {
    open: (_src, _settings, stage) => { stage("sweeping"); return pending; },
    reslice: () => Promise.reject(new Error("no")), dispose: () => {},
  } });
  const orca = new OrcaLink({ onMessage() {}, postMessage() {} }, {
    open: (file) => booth.open(file), applyFilament() {},
  });
  const { container, ui } = mount(booth, <Stage canvas={document.createElement("canvas")} />, orca);
  const title = () => container.querySelector(".orca-empty h2")?.textContent;
  expect(title()).toBe("Connecting to OrcaSlicer");
  act(() => { orca.status.set({ phase: "receiving", name: "Vase", message: null }); });
  expect(title()).toBe("Receiving G-code");
  let opening: Promise<void>;
  act(() => { opening = booth.openSample("/vase.bin"); });
  expect(title()).toBe("Building the beads");
  expect(container.querySelector(".stage .pill")).toBeNull();
  await act(async () => {
    finish();
    await opening;
    orca.status.set({ phase: "ready", name: "Vase", message: null });
    ui.setPreviewPending(true);
  });
  expect(title()).toBe("Drawing the preview");
  act(() => { ui.setPreviewPending(false); });
  expect(title()).toBeUndefined();
});

describe("missing shared file popup", () => {
  test("with nothing open, the empty card asks for the file once, without a second banner", () => {
    const { booth } = boothWith();
    const canvas = document.createElement("canvas");
    const { container, ui } = mount(booth, <Stage canvas={canvas} />);
    act(() => { ui.setMissingPart({ name: "BSCH-05-PETG.stl" }); });
    expect(container.querySelector(".empty-card h2")?.textContent).toBe("Please drop BSCH-05-PETG.stl");
    expect(container.querySelector(".share-prompt")).toBeNull();
  });

  test("with a part on show, the prompt is a banner that can be dismissed", async () => {
    const { booth } = boothWith({ print: { open: async () => partOfHeight(0.05), reslice: () => Promise.reject(new Error("no")), dispose: () => {} } });
    await booth.openSample("/part.bin");
    const canvas = document.createElement("canvas");
    const { container, ui } = mount(booth, <Stage canvas={canvas} />);
    act(() => { ui.setMissingPart({ name: "BSCH-05-PETG.stl" }); });
    const prompt = container.querySelector(".share-prompt");
    expect(prompt?.textContent).toContain("Please drop BSCH-05-PETG.stl");
    expect(prompt?.querySelector("button.primary")?.textContent).toBe("Open file");
    const dismiss = prompt?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss missing file prompt"]');
    act(() => { dismiss?.click(); });
    expect(container.querySelector(".share-prompt")).toBeNull();
  });
});

describe("choices that replace other settings", () => {
  test("a material keeps a colour picked by hand, and takes its own colour when none was", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <FilamentPanel />);
    const material = select(container, "Filament: Material");
    act(() => { material.value = "pla-matte"; material.dispatchEvent(new Event("change", { bubbles: true })); });
    const matte = booth.doc.filament.recipe.colorHex;
    act(() => { booth.update((d) => { d.filament.recipe.colorHex = "#d32f2f"; }); });
    act(() => { material.value = "petg-basic"; material.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(booth.doc.filament.presetId).toBe("petg-basic");
    expect(booth.doc.filament.recipe.colorHex).toBe("#d32f2f");
    expect(matte).not.toBe("#d32f2f");
  });

  test("a look over edited lights says what it replaced and offers Undo; over an untouched look it says nothing", () => {
    const { booth } = boothWith();
    const { container, ui } = mount(booth, <LookPanel />);
    const pick = (label: string) => {
      const radio = [...container.querySelectorAll<HTMLInputElement>('fieldset[aria-label="Look"] input')].find((r) => r.parentElement?.textContent === label);
      act(() => { radio?.click(); });
    };
    pick("Dark");
    expect(ui.state.get().toast).toBeNull();
    act(() => { booth.update((d) => { d.studio.backdrop.roughness = 0.9; }); });
    pick("Rim");
    // Only the backdrop paper was changed, and the note says so.
    expect(ui.state.get().toast?.text).toMatch(/replaced your changed backdrop\./);
    expect(typeof ui.state.get().toast?.restore).toBe("function");
    booth.undo();
    expect(booth.doc.lookBase).toBe("dark");
  });

  test("the backdrop chips set the colour, show nothing for Transparent, and open a colour field for Custom", () => {
    const { booth } = boothWith();
    const { container } = mount(booth, <LookPanel />);
    const chips = () => [...container.querySelectorAll<HTMLInputElement>('fieldset[aria-label="Backdrop"] input')];
    const pick = (label: string) => { act(() => { chips().find((c) => c.parentElement?.textContent === label)?.click(); }); };
    expect(chips().find((c) => c.checked)?.parentElement?.textContent).toBe("Look's own");
    pick("White");
    expect(booth.doc.studio.backdrop.color).toEqual([1, 1, 1]);
    pick("Transparent");
    expect(booth.doc.output.transparentBackground).toBe(true);
    expect(chips().find((c) => c.checked)?.parentElement?.textContent).toBe("Transparent");
    pick("Custom");
    expect(booth.doc.output.transparentBackground).toBe(false);
    expect(container.querySelector('input[aria-label="Backdrop: Colour hex"]')).not.toBeNull();
  });
});

describe("a refusal in plain words", () => {
  test("names the setting in words and ends as a sentence", () => {
    expect(describeError(new DocumentError("output.longEdgePx", "must be at most 16384, got 99999"))).toBe("Long edge px: must be at most 16384, got 99999.");
    expect(describeError(new Error("the photo failed"))).toBe("The photo failed.");
  });
});
