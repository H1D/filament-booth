import { useMemo, type ReactNode } from "react";
import { useDoc, useEdit, useFilamentModified, useHost, usePrint } from "./hooks";
import { Icon } from "./icons";
import { SECTION_PATHS, SECTION_TITLES, restoreOf, sectionState, type SectionId } from "./model";
import { revealOnClick } from "./reveal";

/**
 * One collapsible rail section. The header shows a marker when the section
 * differs from its default, and a reset only then, so an untouched rail is
 * quiet and a touched one says where the changes are.
 *
 * The reset sits beside the summary, not in it: a button inside the summary
 * would be a control inside a control. It comes before the details in the DOM,
 * so Tab meets it with the header, not after the whole section; positioned, it
 * paints over the header row without a z-index.
 */
export function Section({ id, open, children }: { id: SectionId; open?: boolean; children: ReactNode }) {
  const doc = useDoc();
  const print = usePrint();
  const filamentModified = useFilamentModified();
  const edit = useEdit();
  const { booth, ui } = useHost();
  const { modified, reset } = sectionState(id, { doc, print, filamentModified });
  const title = SECTION_TITLES[id];
  const reveal = useMemo(() => revealOnClick(), []);

  return (
    <div className="section-wrap" data-section-wrap={id}>
      {modified && reset !== null ? (
        <button type="button" className="reset" aria-label={`Reset ${title}`}
          onClick={() => {
            const undo = restoreOf(booth.doc, SECTION_PATHS[id]);
            edit(reset);
            ui.toast(`Reset ${title.toLowerCase()} to ${id === "look" || id === "lights" || id === "world" ? "the look" : "its defaults"}.`, () => { edit(undo); });
          }}>
          <Icon name="reset" /><span>Reset</span>
        </button>
      ) : null}
      <details className="section" open={open} data-section={id} data-modified={modified || undefined} {...reveal.details}>
        <summary {...reveal.summary}>
          <Icon name="chevron" />
          <h2>{title}</h2>
          {modified ? <span className="mod"><span className="sr-only">changed</span></span> : null}
        </summary>
        <div className="section-body">{children}</div>
      </details>
    </div>
  );
}
