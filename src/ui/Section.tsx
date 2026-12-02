import type { ReactNode } from "react";
import { Disclosure } from "./disclosure";
import { useDoc, useEdit, useFilamentModified, useHost, usePrint } from "./hooks";
import { Icon } from "./icons";
import { SECTION_PATHS, SECTION_TITLES, restoreOf, sectionState, type SectionId } from "./model";

/**
 * One collapsible rail section. The header shows a marker when the section
 * differs from its default, and a Reset only then, so an untouched rail is
 * quiet and a touched one says where the changes are. A Reset says what it
 * did in a toast whose Undo puts the section back, and focus returns here.
 */
export function Section({ id, open, children }: { id: SectionId; open?: boolean; children: ReactNode }) {
  const doc = useDoc();
  const print = usePrint();
  const filamentModified = useFilamentModified();
  const edit = useEdit();
  const { booth, ui } = useHost();
  const { modified, reset } = sectionState(id, { doc, print, filamentModified });
  const title = SECTION_TITLES[id];

  return (
    <Disclosure className="section" open={open} heading="h2" bodyClassName="section-body"
      attrs={{ "data-section": id, "data-modified": modified || undefined }}
      head={<>
        <span className="section-title">{title}</span>
        {modified ? <span className="mod"><span className="sr-only">changed</span></span> : null}
      </>}
      tools={modified && reset !== null ? (
        <button type="button" className="reset" aria-label={`Reset ${title}`}
          onClick={() => {
            const undo = restoreOf(booth.doc, SECTION_PATHS[id]);
            edit(reset);
            ui.toast(id === "look" ? "Reset the backdrop to the look's own."
              : id === "lights" ? "Reset the lights to the look's."
                : id === "world" ? "Reset the backdrop paper and environment to the look's."
                  : `Reset ${title.toLowerCase()} to their defaults.`,
              () => { edit(undo); }, { anchor: `[data-section="${id}"] .disclosure-toggle`, take: true });
          }}>
          <Icon name="reset" /><span>Reset</span>
        </button>
      ) : null}>
      {children}
    </Disclosure>
  );
}
