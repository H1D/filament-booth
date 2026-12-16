import { useState } from "react";
import { saveFile } from "./download";
import { describeError, useHost, usePhotoSession, usePrint, useScenes } from "./hooks";
import { Hint } from "./Hint";
import { Icon } from "./icons";
import { uniqueNames, zipStored } from "./zip";

/**
 * Scenes: whole setups for the one part, each with its own lights, camera,
 * props and output. One is on show and every control edits it. "Render all"
 * queues a photo of every scene, and "Download all" saves the newest photo of
 * each in one ZIP.
 */
export function ScenesPanel() {
  const { booth, photos, ui, orca } = useHost();
  const { scenes, activeId } = useScenes();
  const { run, byScene, queued, sceneId: rendering, batchSize } = usePhotoSession();
  const print = usePrint();
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // Typing in the name box; null shows the scene's name, so Undo of a rename shows through.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const rename = (name: string) => {
    if (active === undefined || name === active.name) { setNameDraft(null); return; }
    try {
      booth.renameScene(active.id, name);
      setNameDraft(null);
      setNameError(null);
    } catch (err) {
      setNameError(describeError(err));
    }
  };
  // An error belongs to the box it was about: a different scene, or a name changed another way (Undo), starts clean.
  const shownName = scenes.find((s) => s.id === activeId)?.name ?? null;
  const [errorFor, setErrorFor] = useState({ scene: activeId, name: shownName });
  if (errorFor.scene !== activeId || errorFor.name !== shownName) { setErrorFor({ scene: activeId, name: shownName }); setNameError(null); setNameDraft(null); }
  const hasPart = print.status === "ready" || (print.status === "error" && print.loaded !== null);
  const running = run.phase === "running";
  const active = scenes.find((s) => s.id === activeId);
  const photographed = scenes.filter((s) => byScene.has(s.id));
  const queuePosition = batchSize - queued.length;

  const attempt = (action: () => void) => {
    try {
      action();
      ui.setNotice(null);
    } catch (e) {
      ui.setNotice(describeError(e));
    }
  };

  const downloadAll = async () => {
    setSaving(true);
    try {
      const shots = photographed.flatMap((s) => { const p = byScene.get(s.id); return p === undefined ? [] : [p]; });
      const names = uniqueNames(shots.map((p) => p.fileName));
      const zip = await zipStored(shots.map((p, i) => ({ name: names[i], data: p.png })));
      const to = await saveFile(orca, `${booth.partName ?? "photos"} scenes.zip`, zip);
      ui.toast(`Saved the photos to ${to}.`);
    } catch (e) {
      ui.setNotice(`Could not save the photos. ${describeError(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const many = scenes.length > 1;
  const waiting = hasPart ? "" : orca === null ? " Your settings carry over when you open a part."
    : " Your settings carry over when the plate opens.";

  return (
    <section className="scene-strip" aria-label="Scenes">
      <div className="scene-row">
        {many ? <ul className="scenes" aria-label="Scenes">
          {scenes.map((scene) => {
            const state = scene.id === rendering ? "rendering"
              : queued.includes(scene.id) ? "queued"
                : byScene.has(scene.id) ? "photo" : null;
            return (
              <li key={scene.id}>
                <button type="button" className="btn scene" aria-pressed={scene.id === activeId}
                  onClick={() => { attempt(() => { booth.switchScene(scene.id); }); }}>
                  <span className="scene-name">{scene.name}</span>
                  {state === null ? null : (
                    <span className="tag" data-tone={state === "photo" ? undefined : "accent"} data-state={state}>
                      {state === "photo" ? "photo" : state === "queued" ? "queued" : "rendering"}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul> : null}
        <button type="button" className="btn quiet add-scene" aria-describedby="scene-hint"
          onClick={() => {
            attempt(() => {
              const from = active?.name ?? "the first scene";
              booth.addScene();
              // Said, since the strip is the only other sign that every change now goes somewhere new.
              const added = booth.scenes.find((s) => s.id === booth.activeSceneId)?.name ?? "a scene";
              ui.toast(`Added ${added}, a copy to change. ${from} stays as it was.`);
            });
          }}>
          <Icon name="plus" />Add scene
        </button>
        <Hint id="scene-hint" label="Scenes" text={(many
          ? "Each scene keeps its own look, camera and photo settings. Download all saves each scene's newest photo in one ZIP."
          : "A scene is a copy of this setup to try another look on.") + waiting} />
      </div>

      {many && active !== undefined ? (
        <div className="scene-tools">
          <div className="row">
            <label className="row-label" htmlFor="scene-name">Name</label>
            {/* Keyed by scene and name, so switching scenes or undoing a rename resets the draft. A refused name stays in the box, explained under it. */}
            <input key={active.id} id="scene-name" type="text" className="text" spellCheck={false} maxLength={60}
              value={nameDraft ?? active.name}
              aria-invalid={nameError !== null} aria-describedby={nameError === null ? undefined : "scene-name-error"}
              onChange={(e) => { setNameDraft(e.target.value); if (nameError !== null) setNameError(null); }}
              onBlur={(e) => { rename(e.target.value); }}
              onKeyDown={(e) => {
                // Enter applies the name and stays in the box, so a refused name can be fixed or dropped with Escape.
                if (e.key === "Enter") rename(e.currentTarget.value);
                else if (e.key === "Escape" && (e.currentTarget.value !== active.name || nameError !== null)) {
                  // Escape drops a typed name; on an untouched name it is left for the photo card.
                  e.preventDefault(); setNameDraft(null); setNameError(null);
                }
              }} />
            {nameError === null ? null : <p className="field-feedback" id="scene-name-error" role="alert">{nameError}</p>}
          </div>
          <div className="actions">
            <button type="button" className="btn quiet danger remove-scene" aria-label={`Remove ${active.name}`}
              onClick={() => {
                attempt(() => {
                  const copy = booth.sceneCopy(activeId);
                  booth.removeScene(activeId);
                  ui.toast(`Removed ${active.name}.`, () => { booth.restoreScene(copy); }, { anchor: [".scenes button[aria-pressed='true']", ".add-scene"], take: true });
                });
              }}>
              <Icon name="remove" />Remove
            </button>
            <button type="button" className="btn render-all" disabled={!hasPart || running}
              onClick={() => { photos.takeAll(scenes.map((s) => s.id)); }}>
              <Icon name="camera" />Render all
            </button>
            <button type="button" className="btn download-all" disabled={photographed.length === 0 || saving}
              onClick={() => { void downloadAll(); }}>
              <Icon name="save" />Download all{photographed.length > 0 ? ` (${photographed.length})` : ""}
            </button>
          </div>
        </div>
      ) : null}
      {batchSize > 0 && running
        ? <p className="hint" role="status">Rendering scene {queuePosition} of {batchSize}. Cancel in the photo card stops the rest.</p>
        : null}
    </section>
  );
}
