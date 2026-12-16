import { useId, useRef } from "react";
import { defaultDocument } from "../document";
import { framePart } from "../scene";
import { downloadAs } from "./download";
import { restoreOf } from "./model";
import { describeError, useEdit, useHost } from "./hooks";
import { Hint } from "./Hint";
import { Icon } from "./icons";

const SETUP_FILE = "booth-setup.json";

export function SetupPanel() {
  const { booth, ui } = useHost();
  const edit = useEdit();
  const input = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const confirmId = useId();
  const keep = useRef<HTMLButtonElement>(null);
  /** Everything a whole-setup change replaces, so its Undo can put it all back. */
  const everything = ["slicing", "filament", "studio", "lookBase", "camera", "pose", "output", "props"] as const;

  const importFile = async (file: File) => {
    try {
      const undo = restoreOf(booth.doc, everything);
      booth.importJson(await file.text());
      ui.setNotice(null);
      ui.toast(`Imported ${file.name}. It replaced every setting of this scene.`, () => { edit(undo); }, { anchor: ".import-json" });
    } catch (e) {
      ui.setNotice(`Could not import ${file.name}. ${describeError(e)}`);
    }
  };

  /** Defaults for every setting. The open part is framed again, since the default camera knows nothing about its size. */
  const resetAll = () => {
    const mesh = booth.scene.part?.mesh ?? null;
    const undo = restoreOf(booth.doc, everything);
    edit((draft) => {
      Object.assign(draft, defaultDocument());
      if (mesh !== null) Object.assign(draft.camera, framePart(mesh, draft.camera, draft.output.aspect));
    });
    confirm.current?.close();
    ui.toast("Reset every setting of this scene.", () => { edit(undo); }, { anchor: ".export-json", take: true });
  };

  return (
    <>
      <div className="actions">
        <button type="button" className="btn export-json" onClick={() => { downloadAs(SETUP_FILE, new Blob([booth.exportJson()], { type: "application/json" })); ui.toast(`Saved the setup to your downloads as ${SETUP_FILE}.`); }}>
          <Icon name="save" />Export JSON
        </button>
        <button type="button" className="btn import-json" onClick={() => { input.current?.click(); }}>
          <Icon name="upload" />Import JSON
        </button>
        <input ref={input} type="file" accept="application/json,.json" hidden aria-label="Import a setup file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file !== undefined) void importFile(file);
          }} />
        <Hint label="Setup" text="Settings save in this browser as you go. Copy link shares every setting. On another machine, open the same model file to use them." />
      </div>
      <div className="actions">
        <button type="button" className="btn danger reset-all" aria-haspopup="dialog"
          onClick={() => { confirm.current?.showModal(); keep.current?.focus(); }}>
          Reset everything
        </button>
      </div>
      {/* A modal confirmation: Tab stays inside, Escape keeps the settings, focus starts on the safe choice
          and goes back to the button that opened it. */}
      <dialog id={confirmId} ref={confirm} className="confirm" role="alertdialog" aria-label="Reset everything"
        aria-describedby={`${confirmId}-text`}>
        <p id={`${confirmId}-text`}>Put every setting of this scene back to its default? The open part and other scenes stay. Undo can bring them back.</p>
        <form method="dialog" className="actions">
          <button ref={keep} type="submit" className="btn primary">Keep my settings</button>
          <button type="button" className="btn quiet danger" onClick={resetAll}>Reset everything</button>
        </form>
      </dialog>
    </>
  );
}
