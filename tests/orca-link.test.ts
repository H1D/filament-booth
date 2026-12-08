// The booth in OrcaSlicer's Photo tab (src/orca/link.ts), against a stand-in for the plugin's side of
// `window.orca`.
import { describe, expect, test } from "vitest";
import { defaultDocument } from "../src/document";
import { OrcaLink, filamentEdit, findOrcaBridge, type OrcaBridge, type OrcaFilament } from "../src/orca/link";

interface Rig {
  readonly link: OrcaLink;
  /** What the booth sent the plugin. */
  readonly sent: Record<string, unknown>[];
  readonly opened: { name: string; text: string; keepCamera: boolean }[];
  readonly filaments: OrcaFilament[];
  /** Delivers a message from the plugin. */
  send(data: unknown): void;
  /** Lets the open() promises settle. */
  settle(): Promise<void>;
}

function rig(): Rig {
  let handler: ((data: unknown) => void) | null = null;
  const sent: Record<string, unknown>[] = [];
  const bridge: OrcaBridge = {
    postMessage: (data) => { sent.push(data as Record<string, unknown>); },
    onMessage: (h) => { handler = h; },
  };
  const opened: Rig["opened"] = [];
  const filaments: OrcaFilament[] = [];
  const link = new OrcaLink(bridge, {
    open: async (file, { keepCamera }) => { opened.push({ name: file.name, text: await file.text(), keepCamera }); },
    applyFilament: (f) => { filaments.push(f); },
    setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1,
  });
  link.start();
  return {
    link, sent, opened, filaments,
    send: (data) => { handler?.(data); },
    settle: async () => { for (let i = 0; i < 5; i++) await new Promise((r) => { setTimeout(r, 0); }); },
  };
}

const SLICE = { id: "a1", name: "3DBenchy", bytes: 12, filament: { preset: "pla-basic", colour: "#00ae42", name: "Bambu PLA Basic" } };

describe("the booth in OrcaSlicer", () => {
  test("only a top-level page with OrcaSlicer's bridge is in OrcaSlicer", () => {
    const orca = { postMessage: () => {}, onMessage: () => {} };
    const win = { top: 1, self: 1 };
    expect(findOrcaBridge({ ...win, orca })).toBe(orca);
    expect(findOrcaBridge(win)).toBeNull();
    expect(findOrcaBridge({ top: 1, self: 2, orca })).toBeNull(); // in a frame
    expect(findOrcaBridge({ ...win, orca: { postMessage: () => {} } })).toBeNull();
  });

  test("says hello, then with nothing sliced asks for a slice", () => {
    const r = rig();
    expect(r.sent[0]).toEqual({ type: "hello", protocol: 1 });
    expect(r.link.status.get().phase).toBe("connecting");
    r.send({ type: "state", phase: "none" });
    expect(r.link.status.get()).toEqual({ phase: "none", name: null, message: null });
  });

  test("fetches a new slice, opens it whole in its filament, and frames it", async () => {
    const r = rig();
    r.send({ type: "state", phase: "ready", gcode: SLICE });
    expect(r.sent.at(-1)).toEqual({ type: "fetch", id: "a1" });
    expect(r.link.status.get()).toMatchObject({ phase: "receiving", name: "3DBenchy" });
    r.send({ type: "chunk", id: "a1", seq: 0, text: "G1 X1\n", last: false });
    r.send({ type: "chunk", id: "zz", seq: 1, text: "nope", last: true }); // another slice's
    r.send({ type: "chunk", id: "a1", seq: 1, text: "G1 X2\n", last: true });
    await r.settle();
    expect(r.opened).toEqual([{ name: "3DBenchy.gcode", text: "G1 X1\nG1 X2\n", keepCamera: false }]);
    expect(r.filaments).toEqual([SLICE.filament]);
    expect(r.link.status.get()).toMatchObject({ phase: "ready", name: "3DBenchy" });
  });

  test("a re-slice keeps the camera and the person's own filament, until OrcaSlicer's filament changes", async () => {
    const r = rig();
    const deliver = async (id: string, filament = SLICE.filament, name = SLICE.name) => {
      r.send({ type: "state", phase: "ready", gcode: { ...SLICE, id, name, filament } });
      r.send({ type: "chunk", id, seq: 0, text: id, last: true });
      await r.settle();
    };
    await deliver("a1");
    r.send({ type: "state", phase: "slicing" });
    expect(r.link.status.get()).toMatchObject({ phase: "slicing", name: "3DBenchy" });
    await deliver("a2");
    expect(r.opened.map((o) => o.keepCamera)).toEqual([false, true]);
    expect(r.filaments).toHaveLength(1);
    await deliver("a3", { preset: "pla-silk", colour: "#d4a017" });
    expect(r.filaments).toHaveLength(2);
    await deliver("b1", { preset: "pla-silk", colour: "#d4a017" }, "Bracket");
    expect(r.opened.at(-1)?.keepCamera).toBe(false); // another project is framed afresh
  });

  test("the same slice offered again is not fetched again; a changed plate is stale", async () => {
    const r = rig();
    r.send({ type: "state", phase: "ready", gcode: SLICE });
    r.send({ type: "state", phase: "ready", gcode: SLICE }); // while it is on its way
    expect(r.sent.filter((m) => m.type === "fetch")).toHaveLength(1);
    r.send({ type: "chunk", id: "a1", seq: 0, text: "x", last: true });
    await r.settle();
    r.send({ type: "state", phase: "ready", gcode: SLICE });
    expect(r.sent.filter((m) => m.type === "fetch")).toHaveLength(1);
    r.send({ type: "state", phase: "stale" });
    expect(r.link.status.get()).toMatchObject({ phase: "stale", name: "3DBenchy" });
  });

  test("a slice that cannot be read says why", () => {
    const r = rig();
    r.send({ type: "state", phase: "ready", gcode: SLICE });
    r.send({ type: "fetch-failed", id: "a1", message: "OrcaSlicer removed the file" });
    expect(r.link.status.get()).toEqual({ phase: "failed", name: "3DBenchy", message: "OrcaSlicer removed the file" });
  });

  test("saves a photo through the plugin in pieces and resolves with where it went", async () => {
    const r = rig();
    const bytes = new Uint8Array(2_000_000).map((_, i) => i % 251);
    const saving = r.link.save("benchy.png", new Blob([bytes]));
    await r.settle();
    const parts = r.sent.filter((m) => m.type === "save");
    expect(parts.map((m) => [m.seq, m.last])).toEqual([[0, false], [1, false], [2, true]]);
    const joined = Uint8Array.from(parts.flatMap((m) => [...atob(m.data as string)].map((c) => c.charCodeAt(0))));
    expect(joined).toEqual(bytes);
    r.send({ type: "saved", id: parts[0].id, path: "/home/me/Pictures/benchy.png" });
    await expect(saving).resolves.toBe("/home/me/Pictures/benchy.png");
    const refused = r.link.save("x.png", new Blob(["x"]));
    await r.settle();
    r.send({ type: "save-failed", id: r.sent.at(-1)?.id, message: "the Pictures folder is read-only" });
    await expect(refused).rejects.toThrow("the Pictures folder is read-only");
  });

  test("asks the plugin to show a saved photo, and says when it could not", async () => {
    const r = rig();
    const shown = r.link.reveal("/home/me/Pictures/benchy.png");
    expect(r.sent.at(-1)).toMatchObject({ type: "reveal", path: "/home/me/Pictures/benchy.png" });
    r.send({ type: "revealed", id: r.sent.at(-1)?.id });
    await expect(shown).resolves.toBeUndefined();
    const refused = r.link.reveal("/etc/passwd");
    r.send({ type: "reveal-failed", id: r.sent.at(-1)?.id, message: "that photo is not where it was saved" });
    await expect(refused).rejects.toThrow("that photo is not where it was saved");
  });

  test("OrcaSlicer's filament becomes the nearest booth preset in its colour", () => {
    const doc = structuredClone(defaultDocument());
    filamentEdit({ preset: "pla-silk", colour: "#D4A017" })(doc);
    expect(doc.filament.presetId).toBe("pla-silk");
    expect(doc.filament.recipe.colorHex).toBe("#d4a017");
    filamentEdit({ preset: "abs-unknown" })(doc);
    expect(doc.filament.presetId).toBe("pla-basic");
  });
});
