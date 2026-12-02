import { useId, useRef } from "react";
import { defaultDocument } from "../document";
import { framePart } from "../scene";
import { downloadAs } from "./download";
import { describeError, useEdit, useHost } from "./hooks";
import { Icon } from "./icons";

const SETUP_FILE = "booth-setup.json";

export function SetupPanel() {
  const { booth, ui } = useHost();
  const edit = useEdit();
  const input = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLDivElement>(null);
  const confirmId = useId();
  const importFile = async (file: File) => {
    try {
      booth.importJson(await file.text());
      ui.setNotice(null);
    } catch (e) {
      ui.setNotice(`Could not import ${file.name}. ${describeError(e)}`);
    }
  };

  /** Defaults for every setting. The open part is framed again, since the default camera knows nothing about its size. */
  const resetAll = () => {
    const mesh = booth.scene.part?.mesh ?? null;
    edit((draft) => {
      Object.assign(draft, defaultDocument());
      if (mesh !== null) Object.assign(draft.camera, framePart(mesh, draft.camera, draft.output.aspect));
    });
    confirm.current?.hidePopover();
  };

  return (
    <>
      <div className="actions">
        <button type="button" className="btn" onClick={() => { downloadAs(SETUP_FILE, new Blob([booth.exportJson()], { type: "application/json" })); }}>
          <Icon name="save" />Export JSON
        </button>
        <button type="button" className="btn" onClick={() => { input.current?.click(); }}>
          <Icon name="upload" />Import JSON
        </button>
        <input ref={input} type="file" accept="application/json,.json" hidden aria-label="Import a setup file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file !== undefined) void importFile(file);
          }} />
      </div>
      <p className="hint">Settings save in this browser as you go. Copy link, in the top bar, copies a link with every setting; whoever opens it on another machine drops the same model file in.</p>
      <div className="actions">
        <button type="button" className="btn danger reset-all" popoverTarget={confirmId} popoverTargetAction="toggle">
          Reset everything
        </button>
      </div>
      <div id={confirmId} ref={confirm} popover="auto" className="confirm" role="alertdialog" aria-label="Reset everything">
        <p>Put every setting of this scene back to its default? The open part and other scenes stay. Undo can bring them back.</p>
        <div className="actions">
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- a confirmation takes focus on its safe choice when it opens. */}
          <button type="button" className="btn" popoverTarget={confirmId} popoverTargetAction="hide" autoFocus>Keep my settings</button>
          <button type="button" className="btn primary" onClick={resetAll}>Reset everything</button>
        </div>
      </div>
    </>
  );
}
