import { useMemo, type ReactNode } from "react";
import { useDoc, useEdit, useFilamentModified, usePrint } from "./hooks";
import { Icon } from "./icons";
import { SECTION_TITLES, sectionState, type SectionId } from "./model";
import { revealOnClick } from "./reveal";

/**
 * One collapsible rail section. The header shows a marker when the section
 * differs from its default, and a reset only then, so an untouched rail is
 * quiet and a touched one says where the changes are.
 *
 * The reset sits beside the summary, not in it: a button inside the summary
 * would be a control inside a control. It follows the details in the DOM, so
 * it paints over the header row without a z-index.
 */
export function Section({ id, open, children }: { id: SectionId; open?: boolean; children: ReactNode }) {
  const doc = useDoc();
  const print = usePrint();
  const filamentModified = useFilamentModified();
  const edit = useEdit();
  const { modified, reset } = sectionState(id, { doc, print, filamentModified });
  const title = SECTION_TITLES[id];
  const reveal = useMemo(() => revealOnClick(), []);

  return (
    <div className="section-wrap" data-section-wrap={id}>
      <details className="section" open={open} data-section={id} data-modified={modified || undefined} {...reveal.details}>
        <summary {...reveal.summary}>
          <Icon name="chevron" />
          <h2>{title}</h2>
          {modified ? <span className="mod"><span className="sr-only">changed</span></span> : null}
        </summary>
        <div className="section-body">{children}</div>
      </details>
      {modified && reset !== null ? (
        <button type="button" className="reset" aria-label={`Reset ${title}`}
          onClick={() => { edit(reset); }}>
          <Icon name="reset" /><span>Reset</span>
        </button>
      ) : null}
    </div>
  );
}
